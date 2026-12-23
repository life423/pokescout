import type { Allocate } from "../db/ai-budget.ts";
import { dailyAiLimit } from "../accounts/provider-budget.ts";

const units = 1e9;
const ceiling = 30 * units;
// This is only a connection hint, never a cached allowance. The pool can
// close an idle connection at 60 seconds. A grant remains authoritative.
const warmMs = 45_000;
class InvalidAllocation extends Error {}

// A process may spend only its own prefunded balance. It is deliberately
// transient: restoring a file snapshot must never restore spendable credit.
// Holds use the spending guard's serial queue. Probes run outside its lease.
export function dailyPool(allocate: Allocate, now = Date.now) {
    let balance = 0, date = "";
    let warm: { day: string; at: number } | undefined;
    let reading: { day: string; result: Promise<number> } | undefined;
    let funding: ReturnType<Allocate> | undefined;
    let granting = false, grantRevision = 0;
    const holds = new WeakMap<object, { day: string; amount: number }>();
    async function allocation(day: string, need: number) {
        const limit = Math.floor(dailyAiLimit() * units);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            if (need > 0 && granting) throw Error("Previous daily allocation still pending");
            const request = allocate(day, need, limit);
            if (need > 0) {
                // A timeout does not cancel a transaction. Block another grant
                // until the underlying request settles. A late reply never adds balance.
                granting = true;
                const done = () => { granting = false; grantRevision++; };
                void request.then(done, done);
            }
            const result = await Promise.race([request,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(Error("Daily allocation timed out")), 5000);
                })]);
            const { allocated, granted } = result;
            if (![allocated, granted].every(Number.isSafeInteger) || granted < 0 || allocated < granted ||
                allocated > ceiling || (granted && (!need || granted < need || allocated > limit || granted > Math.max(need, 250000000))))
                throw new InvalidAllocation("Invalid daily allocation");
            if (need > 0) warm = { day, at: now() };
            return result;
        } catch (error) {
            warm = undefined;
            throw error;
        } finally { clearTimeout(timer); }
    }
    // Only a zero-need SELECT is retryable. Share a pending probe across a
    // worker burst. Never reuse its returned total for a later admission.
    async function readCommitted(day: string) {
        const revision = grantRevision;
        const { allocated } = await allocation(day, 0);
        // A grant that settled during the read can make its total stale.
        if (funding || granting || revision !== grantRevision) throw Error("Daily allocation changed during read");
        // Take both halves of this snapshot before yielding again. A grant
        // can change the balance while the shared promise is being delivered.
        const unspent = day === date ? balance : 0;
        if (unspent > allocated) throw new InvalidAllocation("Daily balance exceeds allocation");
        warm = { day, at: now() };
        return allocated - unspent;
    }
    function preflight(day: string): Promise<number> {
        if (granting) return Promise.reject(Error("Daily allocation still pending"));
        if (reading?.day === day) return reading.result;
        const result = (async () => {
            try { return await readCommitted(day); }
            catch (error) {
                if (error instanceof InvalidAllocation) throw error;
                // The read might have started first. Wait only for the bounded
                // grant attempt. A timeout or unknown outcome stays closed.
                if (funding) await funding;
                if (granting) throw error;
                return readCommitted(day);
            }
        })().finally(() => { if (reading?.result === result) reading = undefined; });
        reading = { day, result };
        return result;
    }
    return {
        preflight,
        needsPreflight(day: string, usd: number) {
            if (day === date && Math.round(usd * units) <= balance) return false;
            const elapsed = warm?.day === day ? now() - warm.at : Infinity;
            return elapsed < 0 || elapsed >= warmMs;
        },
        async committed(day: string) {
            // Wait only for the current bounded attempt, never a late SQL
            // reply. On timeout the probe still refuses while granting is true.
            if (funding) await funding;
            return await preflight(day) / units;
        },
        async hold(day: string, reservation: object, usd: number) {
            const amount = Math.round(usd * units);
            if (!Number.isSafeInteger(amount) || amount <= 0) throw Error("Invalid daily hold");
            if (date !== day) { date = day; balance = 0; }
            if (amount > balance) {
                funding = allocation(day, amount - balance);
                try {
                    const { granted } = await funding;
                    if (!granted) return false;
                    balance += granted;
                } finally { funding = undefined; }
            }
            balance -= amount;
            holds.set(reservation, { day, amount });
            return true;
        },
        settle(reservation: object, actual: number) {
            const hold = holds.get(reservation);
            holds.delete(reservation);
            if (hold?.day === date) balance += hold.amount - Math.round(actual * units);
        },
    };
}
