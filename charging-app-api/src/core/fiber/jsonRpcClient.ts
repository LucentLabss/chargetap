export class FiberRpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "FiberRpcError";
    this.code = code;
  }
}

export type FiberJsonRpcClient = {
  call<Result>(method: string, parameters?: object): Promise<Result>;
};

type JsonRpcResponse<Result> =
  | { result: Result; error?: undefined }
  | { result?: undefined; error: { code: number; message: string } };

export function createFiberJsonRpcClient(options: {
  endpointUrl: string;
  bearerToken?: string;
  fetchImplementation?: typeof fetch;
}): FiberJsonRpcClient {
  const { endpointUrl, bearerToken, fetchImplementation = fetch } = options;
  let nextRequestId = 1;

  return {
    async call<Result>(method: string, parameters?: object): Promise<Result> {
      const response = await fetchImplementation(endpointUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: nextRequestId++,
          method,
          params: parameters === undefined ? [] : [parameters],
        }),
      });
      if (!response.ok) {
        throw new FiberRpcError(response.status, `Fiber node answered ${method} with HTTP ${response.status}`);
      }
      const body = (await response.json()) as JsonRpcResponse<Result>;
      if (body.error) throw new FiberRpcError(body.error.code, body.error.message);
      return body.result;
    },
  };
}
