import type { Allocate } from "../db/ai-budget.ts";
import { dailyAiLimit } from "../accounts/provider-budget.ts";

const units = 1e9;
const ceiling = 30 * units;

// A process may spend only its own prefunded balance. It is deliberately
// transient: restoring a file snapshot must never restore spendable credit.
// Called under the spending guard's serial queue, including receipt refunds.
export function dailyPool(allocate: Allocate) {
    let balance = 0, date = "";
    const holds = new WeakMap<object, { day: string; amount: number }>();
    async function allocation(day: string, need: number) {
        const limit = Math.floor(dailyAiLimit() * units);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const result = await Promise.race([allocate(day, need, limit),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(Error("Daily allocation timed out")), 5000);
                })]);
            const { allocated, granted } = result;
            if (![allocated, granted].every(Number.isSafeInteger) || granted < 0 || allocated < granted ||
                allocated > ceiling || (granted && (!need || granted < need || allocated > limit || granted > Math.max(need, 250000000))))
                throw Error("Invalid daily allocation");
            return result;
        } finally { clearTimeout(timer); }
    }
    return {
        async committed(day: string) {
            const { allocated } = await allocation(day, 0);
            return (allocated - (day === date ? balance : 0)) / units;
        },
        async hold(day: string, reservation: object, usd: number) {
            const amount = Math.round(usd * units);
            if (!Number.isSafeInteger(amount) || amount <= 0) throw Error("Invalid daily hold");
            if (date !== day) { date = day; balance = 0; }
            if (amount > balance) {
                const { granted } = await allocation(day, amount - balance);
                if (!granted) return false;
                balance += granted;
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
