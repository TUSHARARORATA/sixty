import { handle } from "./api.mjs";
export default { fetch: (req, env) => handle(req, env) };
