import { ALONG_SEATS } from "./fare";

export type CabinSeatId = "front" | "rear_left" | "rear_right";

export type CabinSeat = {
  id: CabinSeatId;
  index: number;
  label: string;
  short: string;
};

/** Passenger seats only. Driver stays locked on the cabin drawing. */
const ALL_CABIN_SEATS: CabinSeat[] = [
  { id: "front", index: 0, label: "Front seat", short: "Front" },
  { id: "rear_left", index: 1, label: "Rear left seat", short: "Rear L" },
  { id: "rear_right", index: 2, label: "Rear right seat", short: "Rear R" },
];

export const CABIN_SEATS = ALL_CABIN_SEATS.slice(0, ALONG_SEATS);

export function seatByIndex(index: number) {
  return CABIN_SEATS.find((seat) => seat.index === index) ?? CABIN_SEATS[0];
}

/** Prefer explicit occupied indices; fall back to the first `taken` seats. */
export function occupiedSeatSet(taken: number, occupied?: number[] | null) {
  if (occupied && occupied.length) {
    return new Set(occupied.filter((index) => index >= 0 && index < CABIN_SEATS.length));
  }
  const set = new Set<number>();
  for (let index = 0; index < Math.max(0, taken) && index < CABIN_SEATS.length; index += 1) {
    set.add(index);
  }
  return set;
}

export function firstOpenSeat(taken: number, occupied?: number[] | null) {
  const busy = occupiedSeatSet(taken, occupied);
  const open = CABIN_SEATS.find((seat) => !busy.has(seat.index));
  return open?.index ?? -1;
}

export function seatTaken(index: number, taken: number, occupied?: number[] | null) {
  return occupiedSeatSet(taken, occupied).has(index);
}

export function seatLabel(index: number) {
  return seatByIndex(index)?.label || "Seat";
}

/** Free passenger seats for a cabin (indices not in `occupied`). */
export function freeSeatIndices(taken: number, occupied?: number[] | null) {
  const busy = occupiedSeatSet(taken, occupied);
  return CABIN_SEATS.filter((seat) => !busy.has(seat.index)).map((seat) => seat.index);
}

export function freeSeatLabels(taken: number, occupied?: number[] | null) {
  return freeSeatIndices(taken, occupied).map((index) => seatLabel(index));
}
