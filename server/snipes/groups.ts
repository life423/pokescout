import { randomUUID } from "node:crypto";
import path from "node:path";
import type { SniperJob } from "../../shared/sniper.ts";
import { withFileLease } from "../lib/file-lease.ts";
import { jsonStore } from "../lib/json-store.ts";
import { DATA_DIR } from "../lib/paths.ts";

/** In a group, each snipe fires at least this long after the previous auction ends, so its result is known first. */
export const GROUP_SPACING_MS = 60_000;
export const GROUP_NAME_MAX = 60;
export const GROUP_WIN_LIMIT_MAX = 50;

export interface SnipeGroup { id: string; name: string; winLimit: number; jobIds: string[]; createdAt: string }
type Groups = { version: 1; groups: SnipeGroup[] };

export class GroupError extends Error {
    constructor(message: string, readonly status = 400) { super(message); }
}

function validGroup(group: SnipeGroup) {
    return !!group && typeof group.id === "string" && typeof group.name === "string" && group.name.length > 0 && group.name.length <= GROUP_NAME_MAX &&
        Number.isInteger(group.winLimit) && group.winLimit >= 1 && group.winLimit <= GROUP_WIN_LIMIT_MAX &&
        Array.isArray(group.jobIds) && group.jobIds.every(id => typeof id === "string") && Number.isFinite(Date.parse(group.createdAt));
}
function validGroups(value: unknown): value is Groups {
    const data = value as Groups | null;
    return !!data && data.version === 1 && Array.isArray(data.groups) && data.groups.every(validGroup);
}

function cleanName(name: unknown) {
    const text = typeof name === "string" ? name.replace(/\s+/g, " ").trim() : "";
    if (!text || text.length > GROUP_NAME_MAX) throw new GroupError(`Name the group in 1–${GROUP_NAME_MAX} characters.`);
    return text;
}
function cleanLimit(limit: unknown) {
    if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > GROUP_WIN_LIMIT_MAX) throw new GroupError(`Win limit must be a whole number from 1 to ${GROUP_WIN_LIMIT_MAX}.`);
    return limit as number;
}

const endsAt = (job: SniperJob) => Date.parse(job.quote.endTime);
const firesAt = (job: SniperJob) => endsAt(job) - job.leadSeconds * 1000;

/**
 * Another live snipe in the group that sits too close to this one, if any. Of any two, the one ending
 * later must fire at least GROUP_SPACING_MS after the earlier auction ends, so the earlier result
 * (checked a few seconds after its end) can cancel it when the group already has its wins.
 */
export function spacingConflict(job: SniperJob, others: SniperJob[]): SniperJob | undefined {
    return others.find(other => {
        if (other.id === job.id || (other.status !== "ARMED" && other.status !== "SUBMITTING")) return false;
        const [first, second] = endsAt(other) <= endsAt(job) ? [other, job] : [job, other];
        return firesAt(second) - endsAt(first) < GROUP_SPACING_MS;
    });
}

interface Services {
    file?: string;
    now?: () => number;
    jobs: () => Promise<SniperJob[]>;
}

export function createSnipeGroups(services: Services) {
    const file = services.file ?? path.join(DATA_DIR, "snipe-groups.json");
    const now = services.now ?? Date.now;
    const store = jsonStore<Groups>(file, () => ({ version: 1, groups: [] }), validGroups);
    const locked = <T>(run: () => Promise<T>) => withFileLease(file, run, { timeoutError: () => new GroupError("Snipe groups are busy.", 503) });
    const find = (data: Groups, id: string) => {
        const group = data.groups.find(entry => entry.id === id);
        if (!group) throw new GroupError("Group was not found.", 404);
        return group;
    };

    async function list() { return (await store.read()).groups; }

    async function create(input: { name: unknown; winLimit: unknown }) {
        const group: SnipeGroup = { id: randomUUID(), name: cleanName(input.name), winLimit: cleanLimit(input.winLimit), jobIds: [], createdAt: new Date(now()).toISOString() };
        return locked(() => store.change(data => { data.groups.push(group); return group; }));
    }

    async function update(id: string, input: { name?: unknown; winLimit?: unknown }) {
        const name = input.name === undefined ? undefined : cleanName(input.name);
        const winLimit = input.winLimit === undefined ? undefined : cleanLimit(input.winLimit);
        return locked(() => store.change(data => {
            const group = find(data, id);
            if (name !== undefined) group.name = name;
            if (winLimit !== undefined) group.winLimit = winLimit;
            return { ...group };
        }));
    }

    /** Deleting a group keeps its snipes; they just stop sharing a win limit. */
    function remove(id: string) {
        return locked(() => store.change(data => { find(data, id); data.groups = data.groups.filter(group => group.id !== id); }));
    }

    /** Add a scheduled snipe to a group (moving it out of any other group). */
    function addJob(id: string, jobId: string) {
        return locked(async () => {
            const jobs = await services.jobs();
            const job = jobs.find(entry => entry.id === jobId);
            if (!job) throw new GroupError("Snipe was not found.", 404);
            if (job.status !== "ARMED") throw new GroupError("Only scheduled snipes can join a group.", 409);
            return store.change(data => {
                const group = find(data, id);
                if (group.jobIds.includes(jobId)) return { ...group };
                const members = jobs.filter(entry => group.jobIds.includes(entry.id));
                const clash = spacingConflict(job, members);
                if (clash) throw new GroupError(`In a group, each snipe must fire at least a minute after the one before it ends. This one is too close to “${clash.quote.title}”.`, 409);
                for (const other of data.groups) other.jobIds = other.jobIds.filter(entry => entry !== jobId);
                group.jobIds.push(jobId);
                return { ...group };
            });
        });
    }

    function removeJob(id: string, jobId: string) {
        return locked(() => store.change(data => {
            const group = find(data, id);
            group.jobIds = group.jobIds.filter(entry => entry !== jobId);
            return { ...group };
        }));
    }

    function groupOf(groups: SnipeGroup[], jobId: string) { return groups.find(group => group.jobIds.includes(jobId)); }

    return { list, create, update, remove, addJob, removeJob, groupOf };
}

export type SnipeGroups = ReturnType<typeof createSnipeGroups>;

/**
 * Once a group has its wins, cancel the rest of its scheduled snipes. Returns the ids it cancelled.
 * A cancel that loses a race with the scheduler (already firing) is left alone.
 */
export async function enforceWinLimits({ groups, jobs, wins, cancel }: {
    groups: SnipeGroup[];
    jobs: SniperJob[];
    wins: (jobId: string) => boolean;
    cancel: (jobId: string) => Promise<unknown>;
}): Promise<string[]> {
    const cancelled: string[] = [];
    for (const group of groups) {
        const members = jobs.filter(job => group.jobIds.includes(job.id));
        if (members.filter(job => wins(job.id)).length < group.winLimit) continue;
        for (const job of members) {
            if (job.status !== "ARMED") continue;
            try { await cancel(job.id); cancelled.push(job.id); }
            catch { /* already started or finished */ }
        }
    }
    return cancelled;
}
