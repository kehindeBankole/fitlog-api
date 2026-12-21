import type { Context } from "hono";

/** Hono environment shared by every route and middleware. */
export type AppEnv = {
  Bindings: Env;
  Variables: {
    /** Set by the auth middleware for authenticated routes. */
    userId: string;
  };
};

export type AppContext = Context<AppEnv>;
