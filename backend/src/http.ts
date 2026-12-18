/**
 * Node HTTP server exposing ChargeTap's REST endpoints (/health, /api/ports, /api/sessions) with CORS and JSON error handling.
 */
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import type { AppConfig } from "./config.ts";
import type { ChargeTapService } from "./service.ts";
import { ACCOUNT_ID_HEADER, CHARGING_API_PATH_PREFIX, type ChargingApi } from "./fiber/http/chargingApi.ts";
import { AppError, type ChargingMode, type ErrorDto } from "./types.ts";

const MAX_BODY_BYTES = 64 * 1024;

function writeJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  corsOrigin: string,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": corsOrigin,
    "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
    "access-control-allow-headers": `content-type,${ACCOUNT_ID_HEADER}`,
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new AppError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds 64KB limit");
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError(400, "INVALID_INPUT", "Request body must be a JSON object");
  }

  return parsed as Record<string, unknown>;
}

function parseProxyTarget(target: string): { host: string; port: number } {
  const lastColon = target.lastIndexOf(":");
  if (lastColon <= 0) {
    throw new Error(`Invalid fiberWsProxyTarget '${target}'; expected host:port`);
  }
  const host = target.slice(0, lastColon);
  const port = Number(target.slice(lastColon + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port in fiberWsProxyTarget '${target}'`);
  }
  return { host, port };
}

function attachWebSocketUpgradeProxy(server: http.Server, target: string): void {
  const { host, port } = parseProxyTarget(target);
  server.on("upgrade", (req: http.IncomingMessage, clientSocket: Duplex, head: Buffer) => {
    const upstream = net.connect(port, host);
    const cleanup = () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };

    upstream.on("error", cleanup);
    clientSocket.on("error", cleanup);
    upstream.on("close", cleanup);
    clientSocket.on("close", cleanup);

    upstream.once("connect", () => {
      const lines = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1] ?? "";
        if (name) {
          lines.push(`${name}: ${value}`);
        }
      }
      lines.push("", "");
      upstream.write(lines.join("\r\n"));
      if (head.length > 0) {
        upstream.write(head);
      }
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });
  });
}

export function createHttpServer(
  service: ChargeTapService,
  config: Pick<AppConfig, "corsOrigin" | "fiberWsProxyTarget">,
  chargingApi: ChargingApi | null = null,
): http.Server {
  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      if (method === "OPTIONS") {
        res.writeHead(204, {
          "access-control-allow-origin": config.corsOrigin,
          "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
          "access-control-allow-headers": `content-type,${ACCOUNT_ID_HEADER}`,
          "access-control-max-age": "86400",
        });
        res.end();
        return;
      }

      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname;

      if (pathname.startsWith(`${CHARGING_API_PATH_PREFIX}/`)) {
        if (!chargingApi) {
          throw new AppError(503, "CHARGING_NOT_CONFIGURED", "Fiber charging is not configured on this server");
        }
        const accountHeader = req.headers[ACCOUNT_ID_HEADER];
        const chargingResponse = await chargingApi.handle({
          method,
          pathname,
          accountId: typeof accountHeader === "string" && accountHeader !== "" ? accountHeader : undefined,
          readJsonBody: () => readJsonBody(req),
        });
        if (chargingResponse) {
          writeJson(res, chargingResponse.statusCode, chargingResponse.body, config.corsOrigin);
          return;
        }
      }

      if (method === "GET" && pathname === "/health") {
        if (chargingApi) {
          const merchantHealth = await chargingApi.checkHealth();
          writeJson(
            res,
            merchantHealth.reachable ? 200 : 503,
            {
              ok: merchantHealth.reachable,
              charging: {
                enabled: true,
                ...merchantHealth,
              },
            },
            config.corsOrigin,
          );
          return;
        }
        const health = await service.health();
        writeJson(
          res,
          health.ok ? 200 : 503,
          {
            ...health,
            charging: { enabled: false },
          },
          config.corsOrigin,
        );
        return;
      }

      if (method === "GET" && pathname === "/api/ports") {
        const ports = service.listPorts();
        writeJson(res, 200, { ports }, config.corsOrigin);
        return;
      }

      const portMatch = /^\/api\/ports\/([^/]+)$/.exec(pathname);
      if (method === "GET" && portMatch) {
        const portId = decodeURIComponent(portMatch[1]!);
        const port = service.getPort(portId);
        writeJson(res, 200, port, config.corsOrigin);
        return;
      }

      const boostMatch = /^\/api\/ports\/([^/]+)\/boost$/.exec(pathname);
      if (method === "POST" && boostMatch) {
        const portId = decodeURIComponent(boostMatch[1]!);
        const body = await readJsonBody(req);
        const boost = service.startFreeBoost(portId, {
          operatorNote:
            typeof body.operatorNote === "string" ? body.operatorNote : undefined,
        });
        writeJson(res, 201, boost, config.corsOrigin);
        return;
      }

      if (method === "POST" && pathname === "/api/sessions") {
        const body = await readJsonBody(req);
        const result = service.startSession({
          portId: typeof body.portId === "string" ? body.portId : "",
          spendingLimitShannons:
            typeof body.spendingLimitShannons === "string"
              ? body.spendingLimitShannons
              : typeof body.spendingLimitShannons === "number" &&
                  Number.isSafeInteger(body.spendingLimitShannons)
                ? String(body.spendingLimitShannons)
                : "",
          startKey: typeof body.startKey === "string" ? body.startKey : "",
          mode:
            typeof body.mode === "string" ? (body.mode as ChargingMode) : undefined,
          initialMinutes:
            typeof body.initialMinutes === "number" ? body.initialMinutes : undefined,
        });
        writeJson(res, result.created ? 201 : 200, result.session, config.corsOrigin);
        return;
      }

      const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
      if (method === "GET" && sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]!);
        const session = service.getSession(sessionId);
        writeJson(res, 200, session, config.corsOrigin);
        return;
      }

      const stopMatch = /^\/api\/sessions\/([^/]+)\/stop$/.exec(pathname);
      if (method === "POST" && stopMatch) {
        const sessionId = decodeURIComponent(stopMatch[1]!);
        const session = service.stopSession(sessionId);
        writeJson(res, 200, session, config.corsOrigin);
        return;
      }

      const extendMatch = /^\/api\/sessions\/([^/]+)\/extend$/.exec(pathname);
      if (method === "POST" && extendMatch) {
        const sessionId = decodeURIComponent(extendMatch[1]!);
        const body = await readJsonBody(req);
        const session = await service.extendSession(sessionId, {
          extendKey: typeof body.extendKey === "string" ? body.extendKey : "",
          minutes: typeof body.minutes === "number" ? body.minutes : undefined,
        });
        writeJson(res, 200, session, config.corsOrigin);
        return;
      }

      throw new AppError(404, "NOT_FOUND", `Route ${method} ${pathname} not found`);
    } catch (error) {
      if (error instanceof AppError) {
        const body: ErrorDto = {
          error: {
            code: error.code,
            message: error.message,
            ...(error.details ? { details: error.details } : {}),
          },
        };
        writeJson(res, error.statusCode, body, config.corsOrigin);
        return;
      }

      console.error("[chargetap-backend] Unhandled HTTP error:", error);
      const body: ErrorDto = {
        error: {
          code: "INTERNAL_ERROR",
          message: "Unexpected internal server error",
        },
      };
      writeJson(res, 500, body, config.corsOrigin);
    }
  });

  if (config.fiberWsProxyTarget) {
    attachWebSocketUpgradeProxy(server, config.fiberWsProxyTarget);
  }

  return server;
}
