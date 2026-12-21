import type { SniperJob } from "../../../shared/sniper.ts";
import type { SnipeGroupView, SnipeOutcome } from "../../../shared/snipes/view.ts";
import { request } from "../api";

export interface SnipeRecord { jobId: string; outcome: SnipeOutcome; finalPrice: number | null; checkedAt: string }
export interface SnipesState { jobs: SniperJob[]; groups: SnipeGroupView[]; outcomes: SnipeRecord[] }

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export function fetchSnipes(signal?: AbortSignal) { return request<SnipesState>("/api/snipes", { signal, cache: "no-store" }); }
export function createGroup(name: string, winLimit: number) { return request<{ group: SnipeGroupView }>("/api/snipes/groups", json("POST", { name, winLimit })); }
export function updateGroup(id: string, change: { name?: string; winLimit?: number }) { return request<{ group: SnipeGroupView }>(`/api/snipes/groups/${encodeURIComponent(id)}`, json("PATCH", change)); }
export function deleteGroup(id: string) { return request<null>(`/api/snipes/groups/${encodeURIComponent(id)}`, json("DELETE")); }
export function addToGroup(id: string, jobId: string) { return request<{ group: SnipeGroupView }>(`/api/snipes/groups/${encodeURIComponent(id)}/snipes`, json("POST", { jobId })); }
export function removeFromGroup(id: string, jobId: string) { return request<{ group: SnipeGroupView }>(`/api/snipes/groups/${encodeURIComponent(id)}/snipes/${encodeURIComponent(jobId)}`, json("DELETE")); }
