export class ChargingServiceError extends Error {
  readonly httpStatus: number;
  constructor(httpStatus: number, message: string) {
    super(message);
    this.name = "ChargingServiceError";
    this.httpStatus = httpStatus;
  }
}

export class InvalidChargingRequestError extends ChargingServiceError {
  constructor(message: string) {
    super(400, message);
    this.name = "InvalidChargingRequestError";
  }
}

export class SessionNotFoundError extends ChargingServiceError {
  constructor() {
    super(404, "Charging session not found");
    this.name = "SessionNotFoundError";
  }
}
