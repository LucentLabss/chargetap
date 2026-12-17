import type { RequestHandler } from "express";

export type AccountResolver = (request: Parameters<RequestHandler>[0]) => string | null | Promise<string | null>;

export const ACCOUNT_ID_HEADER = "x-chargetap-account-id";

export function resolveAccountIdFromHeader(request: Parameters<RequestHandler>[0]): string | null {
  return request.get(ACCOUNT_ID_HEADER) || null;
}

export function requireAccount(resolveAccountId: AccountResolver): RequestHandler {
  return async (request, response, next) => {
    const accountId = await resolveAccountId(request);
    if (accountId === null) {
      response.status(401).json({ message: "Sign in to charge" });
      return;
    }
    response.locals.accountId = accountId;
    next();
  };
}
