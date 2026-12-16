import { io, type Socket } from "socket.io-client";
import { hasRideService, rideBase } from "../lib/api";
import { readToken } from "../lib/session";
import type { DriverCard, TripStage } from "../store/useCustomerStore";

export type TripChatPayload = {
  text: string;
  kind?: "text" | "voice";
  audioUrl?: string;
  durationMs?: number;
};

export type AlongSplitOffer = {
  rideId: string;
  joiningRideId?: string;
  poolId?: string;
  seatIndex: number;
  seatLabel: string;
  currentFare: number;
  proposedFare: number;
  newRiderName: string;
  newRiderKm?: number;
  seatsTaken?: number;
  capacity?: number;
  freeSeats?: number;
  requiresAccept?: boolean;
};

type Handlers = {
  onStatus: (status: "off" | "live" | "reconnecting") => void;
  onDriver: (driver: DriverCard) => void;
  /** Driver adjusted fare / bid before accept — show on matching board. */
  onBid?: (driver: DriverCard) => void;
  onStage: (
    stage: TripStage,
    meta?: {
      pickupPin?: string;
      fare?: number;
      actualKm?: number;
      midTripCancel?: boolean;
      by?: string;
    },
  ) => void;
  onLocation: (latitude: number, longitude: number, heading?: number | null) => void;
  onMessage: (payload: TripChatPayload) => void;
  onNone: () => void;
  onFare?: (fare: number, quoted: number) => void;
  /** Another rider joined your Along — offer a lower distance-split fare. */
  onAlongSplit?: (offer: AlongSplitOffer) => void;
  /** That join ended before you answered — dismiss the approve sheet. */
  onAlongSplitClosed?: (joiningRideId?: string) => void;
  /** Joiner: cabin rider must approve before drivers see this request. */
  onAlongJoinWaiting?: (rideId: string) => void;
  /** Joiner: cabin approved — drivers can accept now. */
  onAlongJoinReady?: (rideId: string) => void;
  /** Joiner: cabin rider declined the share. */
  onAlongJoinRejected?: (rideId: string, reason?: string) => void;
};

let socket: Socket | null = null;
let joinedRideId = "";
/** True while we intentionally tear down — skip the "connection dropped" banner. */
let closing = false;
let everLive = false;

export async function connectRide(handlers: Handlers, rideId?: string): Promise<void> {
  if (!hasRideService()) {
    handlers.onStatus("off");
    return;
  }
  const token = await readToken();
  closing = true;
  socket?.removeAllListeners();
  socket?.close();
  socket = null;
  closing = false;
  joinedRideId = "";
  everLive = false;
  socket = io(rideBase, {
    auth: { token },
    // Polling fallback helps on mobile networks / some Railway proxies.
    transports: ["websocket", "polling"],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 800,
    reconnectionDelayMax: 8_000,
  });

  socket.on("ride:driver", (driver: DriverCard) => handlers.onDriver(driver));
  socket.on("ride:bid", (driver: DriverCard) => handlers.onBid?.(driver));
  socket.on(
    "ride:stage",
    (body: {
      stage: TripStage;
      pickupPin?: string;
      fare?: number;
      actualKm?: number;
      midTripCancel?: boolean;
    }) =>
      handlers.onStage(body.stage, {
        pickupPin:
          body.pickupPin && /^\d{4}$/.test(body.pickupPin) ? body.pickupPin : undefined,
        fare: body.fare,
        actualKm: body.actualKm,
        midTripCancel: body.midTripCancel,
      }),
  );
  // Cancel is also pushed on the user room (not only ride:stage on the ride room).
  socket.on(
    "ride:cancelled",
    (body?: {
      fare?: number;
      actualKm?: number;
      midTripCancel?: boolean;
      by?: string;
    }) =>
      handlers.onStage("cancelled", {
        fare: body?.fare,
        actualKm: body?.actualKm,
        midTripCancel: body?.midTripCancel,
        by: body?.by,
      }),
  );
  socket.on(
    "ride:location",
    (body: { latitude: number; longitude: number; heading?: number | null }) =>
      handlers.onLocation(
        body.latitude,
        body.longitude,
        body.heading != null && Number.isFinite(body.heading) ? body.heading : null,
      ),
  );
  socket.on(
    "trip:message",
    (body: {
      from?: string;
      text?: string;
      kind?: "text" | "voice";
      audioUrl?: string;
      durationMs?: number;
    }) => {
      /** Only inbound driver messages — ignore our own room echo. */
      if (body.from && body.from !== "driver") return;
      const audioUrl = body.audioUrl;
      const kind = body.kind || (audioUrl ? "voice" : "text");
      handlers.onMessage({
        text: (body.text || (audioUrl ? "Voice note" : "")).trim(),
        kind,
        audioUrl,
        durationMs: body.durationMs,
      });
    },
  );
  socket.on("ride:none", () => handlers.onNone());
  socket.on("ride:fare", (body: { fare: number; quoted?: number }) =>
    handlers.onFare?.(body.fare, body.quoted ?? body.fare),
  );
  socket.on("along:split:offer", (body: AlongSplitOffer) => {
    if (!body?.rideId) return;
    if (!(body.proposedFare > 0) && !body.joiningRideId) return;
    handlers.onAlongSplit?.(body);
  });
  socket.on(
    "along:split:reply",
    (body?: { accept?: boolean; joiningRideId?: string }) => {
      if (body?.accept === false) handlers.onAlongSplitClosed?.(body.joiningRideId);
    },
  );
  socket.on("along:join:waiting", (body?: { rideId?: string }) => {
    if (body?.rideId) handlers.onAlongJoinWaiting?.(body.rideId);
  });
  socket.on("along:join:ready", (body?: { rideId?: string }) => {
    if (body?.rideId) handlers.onAlongJoinReady?.(body.rideId);
  });
  socket.on(
    "along:join:rejected",
    (body?: { rideId?: string; reason?: string }) => {
      if (body?.rideId) handlers.onAlongJoinRejected?.(body.rideId, body.reason);
    },
  );
  socket.on("disconnect", () => {
    if (closing) return;
    // Only surface "dropped" after we were live — not during the first handshake.
    if (everLive) handlers.onStatus("reconnecting");
  });
  socket.on("reconnect_attempt", () => {
    if (!closing && everLive) handlers.onStatus("reconnecting");
  });

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(finish, 8_000);
    socket!.on("connect", () => {
      everLive = true;
      handlers.onStatus("live");
      if (rideId) joinRide(rideId);
      else if (joinedRideId) joinRide(joinedRideId);
      clearTimeout(timer);
      finish();
    });
    socket!.on("connect_error", () => {
      // Keep trying via Socket.IO reconnection; only warn if we had been live.
      if (everLive) handlers.onStatus("reconnecting");
      clearTimeout(timer);
      finish();
    });
  });
}

export function joinRide(rideId: string) {
  const id = rideId.trim();
  if (!id || !socket?.connected) return;
  joinedRideId = id;
  socket.emit("ride:join", { id });
}

export function publishRide(event: string, body: unknown) {
  if (!socket?.connected) return;
  socket.emit(event, body);
}

/** Stream passenger GPS into the ride session (admin looking board / disputes). */
export function publishPassengerLocation(
  rideId: string,
  latitude: number,
  longitude: number,
  heading?: number | null,
) {
  if (!socket?.connected || !rideId) return;
  socket.emit("passenger:location", {
    id: rideId,
    latitude,
    longitude,
    heading: heading != null && Number.isFinite(heading) ? heading : undefined,
  });
}

export function stopRide() {
  closing = true;
  if (joinedRideId && socket?.connected) {
    socket.emit("ride:leave", { id: joinedRideId });
  }
  joinedRideId = "";
  everLive = false;
  socket?.removeAllListeners();
  socket?.close();
  socket = null;
  closing = false;
}
