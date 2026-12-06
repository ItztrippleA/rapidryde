import { io, type Socket } from "socket.io-client";
import { adminLogin, hasApi } from "@/lib/api";

const apiBase = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000").replace(/\/$/, "");

export type DeskCancelAlert = {
  id: string;
  by?: string;
  note?: string;
  settlementStatus?: string;
  fare?: number;
  earnings?: number;
  actualKm?: number | null;
  midTripCancel?: boolean;
  priorStatus?: string;
  customerId?: string;
  customerName?: string;
  driverId?: string | null;
  driverName?: string;
  pickup?: string;
  dropoff?: string;
  payment?: string;
};

let socket: Socket | null = null;

/** Live desk room for cancel dispute popups. */
export async function connectDeskSocket(handlers: {
  onCancel: (payload: DeskCancelAlert) => void;
}): Promise<() => void> {
  if (!hasApi()) return () => undefined;
  const { token } = await adminLogin();
  socket?.removeAllListeners();
  socket?.close();
  socket = io(apiBase, {
    auth: { token },
    transports: ["websocket", "polling"],
    reconnection: true,
  });
  socket.on("connect", () => {
    socket?.emit("support:join");
  });
  socket.on("ride:cancelled", (body: DeskCancelAlert) => {
    if (body?.id) handlers.onCancel(body);
  });
  return () => {
    socket?.removeAllListeners();
    socket?.close();
    socket = null;
  };
}
