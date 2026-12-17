import type { RequestHandler } from "express";

export const handleNotFound: RequestHandler = (_request, response) => {
  response.status(404).json({ message: "Not found" });
};
