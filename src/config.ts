import "dotenv/config";
import { z } from "zod";

const Schema = z.object({
  MONGO_URI: z.string().min(1),
  MONGO_DB: z.string().min(1).default("cnft"),
  PORT: z.coerce.number().int().positive(),
  ADMIN_USERNAME: z.string().min(1),
  ADMIN_PASSWORD: z.string().min(1),
  DEPTH: z.coerce.number().int().min(1).max(30),
  DATA_DIR: z.string().min(1),
  TONCENTER_URI: z.string().url(),
});

export type Config = {
  mongoUri: string;
  mongoDb: string;
  port: number;
  adminUsername: string;
  adminPassword: string;
  depth: number;
  dataDir: string;
  toncenterUri: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(`invalid environment configuration:\n${issues}`);
  }
  const e = parsed.data;
  return {
    mongoUri: e.MONGO_URI,
    mongoDb: e.MONGO_DB,
    port: e.PORT,
    adminUsername: e.ADMIN_USERNAME,
    adminPassword: e.ADMIN_PASSWORD,
    depth: e.DEPTH,
    dataDir: e.DATA_DIR,
    toncenterUri: e.TONCENTER_URI,
  };
}
