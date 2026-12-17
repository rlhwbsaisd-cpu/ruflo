import { vi, afterAll } from "vitest";
import dotenv from "dotenv";
import { resolve } from "path";
import fs from "fs";

// Load the .env file when there is one. It holds local settings and is not tracked (f8f4cd4bc untracked
// it for the secrets it held), so a fresh checkout has none and the tests run on an empty env.
const envPath = resolve(__dirname, "../../.env");
const envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf-8") : "";
if (envContent) dotenv.config({ path: envPath });

// Parse the .env content
const envVars = dotenv.parse(envContent);

// Separate public and private variables
const publicEnv: Record<string, string> = {};
const privateEnv: Record<string, string> = {};

for (const [key, value] of Object.entries(envVars)) {
	if (key.startsWith("PUBLIC_")) {
		publicEnv[key] = value;
	} else {
		privateEnv[key] = value;
	}
}

// Without a .env, settings that a deployment provides there are empty. Fill in the ones the specs need
// when .env does not set them:
// - OPENID_NAME_CLAIM: the login callback reads the user's display name from this claim, and an empty
//   one fails its userinfo schema (updateUser.spec). Deployments set "name" (docs/adr/ADR-029).
// - OPENAI_BASE_URL: $lib/server/models fetches `${OPENAI_BASE_URL}/models` when it loads, and throws
//   when it is unset, so every spec importing it (updateUser, conversations-id, user) failed before
//   running. Point it at a host that can never resolve (.invalid, RFC 2606) and answer that one
//   request here with a fixed list: those specs then run offline on the real model-loading code. Any
//   other request goes to the real fetch.
if (!privateEnv.OPENID_NAME_CLAIM) privateEnv.OPENID_NAME_CLAIM = "name";

const TEST_OPENAI_BASE_URL = "http://openai-compatible.invalid/v1";
const TEST_MODEL_LIST = { object: "list", data: [{ id: "test-model" }, { id: "test-model-2" }] };

if (!privateEnv.OPENAI_BASE_URL) {
	privateEnv.OPENAI_BASE_URL = TEST_OPENAI_BASE_URL;
	const realFetch = globalThis.fetch;
	vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		if (url === `${TEST_OPENAI_BASE_URL}/models`) {
			return Promise.resolve(Response.json(TEST_MODEL_LIST));
		}
		return realFetch(input, init);
	});
}

vi.mock("$env/dynamic/public", () => ({
	env: publicEnv,
}));

vi.mock("$env/dynamic/private", async () => {
	return {
		env: {
			...privateEnv,
			// RVF store uses in-memory for tests (no file path = no persistence)
			RVF_DB_PATH: "",
		},
	};
});

afterAll(async () => {
	// No cleanup needed — RVF store is in-memory for tests
});
