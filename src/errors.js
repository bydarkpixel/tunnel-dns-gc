export class UsageError extends Error {}

/** Something could not be read or written. The message is for the user. */
export class StopError extends Error {}

/** The Cloudflare API answered, but with a failure. */
export class ApiError extends StopError {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}
