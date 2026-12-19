import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type QwenRequest = { model: string; requestId: number; prefix: string; suffix: string; parallel: boolean; alternate: boolean };

export interface Bridge {
  invoke<T = unknown>(
    command: string,
    args?: Record<string, unknown>,
  ): Promise<T>;
  on(event: string, handler: (payload: any) => void): Promise<() => void>;
  suggestLine?(request: QwenRequest, progress?: (text: string) => void): Promise<string | null>;
}
export const nativeBridge: Bridge = {
  invoke,
  on: (event, handler) => listen(event, (message) => handler(message.payload)),
  suggestLine: (request, progress) => invoke("qwen_suggest", { request, progress: new Channel(progress), stream: !!progress }),
};
