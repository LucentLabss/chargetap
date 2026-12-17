import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type RecordedRpcCall = { method: string; parameters: unknown };
export type StubRpcHandlers = Record<string, (parameters: any) => unknown>;

export type StubFiberRpcServer = {
  endpointUrl: string;
  calls: RecordedRpcCall[];
  close(): Promise<void>;
};

export async function startStubFiberRpcServer(handlers: StubRpcHandlers): Promise<StubFiberRpcServer> {
  const calls: RecordedRpcCall[] = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { id, method, params } = JSON.parse(body);
      const parameters = params[0];
      calls.push({ method, parameters });
      response.setHeader("content-type", "application/json");
      const handler = handlers[method];
      if (!handler) {
        response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: `no stub for ${method}` } }));
        return;
      }
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result: handler(parameters) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpointUrl: `http://127.0.0.1:${port}/`,
    calls,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
