import { env } from "./config.js";
import { buildApp } from "./app.js";
import { seedDemoUsers } from "./seed.js";

await seedDemoUsers();
const app = await buildApp();

await app.listen({ port: env.port, host: "0.0.0.0" });
