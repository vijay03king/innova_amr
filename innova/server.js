const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { URL } = require("node:url");
const { readState, writeState } = require("./server/database");
const { cancelMission, createMission } = require("./server/planner");
const { createInitialState, hydrateState } = require("./server/world");
const { createSimulation } = require("./server/simulation");

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function sendJson(response, status, value) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(value));
}

function applyApiCors(request, response) {
  const origin = request.headers.origin;
  if (!origin) return;

  const allowedOrigins = (process.env.CORS_ORIGINS || "*")
    .split(",")
    .map((value) => value.trim());
  if (!allowedOrigins.includes("*") && !allowedOrigins.includes(origin)) return;

  response.setHeader(
    "access-control-allow-origin",
    allowedOrigins.includes("*") ? "*" : origin,
  );
  response.setHeader("vary", "Origin");
  response.setHeader(
    "access-control-allow-methods",
    "GET, POST, DELETE, OPTIONS",
  );
  response.setHeader("access-control-allow-headers", "Content-Type");
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 100_000) {
        reject(new Error("Request body is too large."));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Request body must be valid JSON."));
      }
    });
    request.on("error", reject);
  });
}

function serveStatic(pathname, response) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const file = path.resolve(PUBLIC, `.${requested}`);
  if (!file.startsWith(`${PUBLIC}${path.sep}`)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  fs.readFile(file, (error, content) => {
    if (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : 500);
      response.end(
        error.code === "ENOENT" ? "Not found" : "Unable to read file",
      );
      return;
    }
    response.writeHead(200, {
      "content-type":
        MIME_TYPES[path.extname(file)] || "application/octet-stream",
      "cache-control": "no-cache",
    });
    response.end(content);
  });
}

function createAppServer() {
  const state = hydrateState(readState(createInitialState));
  writeState(state);
  const simulation = createSimulation(state, writeState);
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const isApiRequest = url.pathname.startsWith("/api/");
    if (isApiRequest) applyApiCors(request, response);
    try {
      if (request.method === "OPTIONS" && isApiRequest) {
        response.writeHead(204);
        response.end();
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/health") {
        sendJson(response, 200, { ok: true, service: "amr-fleet-control" });
      } else if (request.method === "GET" && url.pathname === "/api/state") {
        sendJson(response, 200, simulation.getState());
      } else if (request.method === "GET" && url.pathname === "/api/events") {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        response.write(`data: ${JSON.stringify(simulation.getState())}\n\n`);
        const onState = (snapshot) =>
          response.write(`data: ${JSON.stringify(snapshot)}\n\n`);
        simulation.emitter.on("state", onState);
        response.on("close", () => simulation.emitter.off("state", onState));
      } else if (
        request.method === "POST" &&
        url.pathname === "/api/missions"
      ) {
        const input = await readBody(request);
        const mission = createMission(state, input);
        writeState(state);
        sendJson(response, 201, { mission, state: simulation.getState() });
      } else if (
        request.method === "DELETE" &&
        url.pathname.startsWith("/api/missions/")
      ) {
        const id = decodeURIComponent(
          url.pathname.slice("/api/missions/".length),
        );
        const mission = cancelMission(state, id);
        writeState(state);
        sendJson(response, 200, { mission, state: simulation.getState() });
      } else if (
        request.method === "POST" &&
        url.pathname === "/api/simulation/toggle"
      ) {
        sendJson(response, 200, simulation.toggle());
      } else if (
        request.method === "POST" &&
        url.pathname === "/api/simulation/reset"
      ) {
        sendJson(response, 200, simulation.reset());
      } else if (
        request.method === "POST" &&
        url.pathname === "/api/scenarios/obstacle"
      ) {
        const input = await readBody(request);
        sendJson(response, 200, simulation.addObstacle(input.kind));
      } else if (
        request.method === "POST" &&
        url.pathname.startsWith("/api/robots/")
      ) {
        const [, , , id, action] = url.pathname.split("/");
        if (action !== "control") throw new Error("Unknown robot endpoint.");
        const input = await readBody(request);
        sendJson(
          response,
          200,
          simulation.controlRobot(decodeURIComponent(id), input.action),
        );
      } else if (request.method === "GET" && url.pathname.startsWith("/api/")) {
        sendJson(response, 404, { error: "API endpoint not found." });
      } else if (request.method === "GET") {
        serveStatic(url.pathname, response);
      } else {
        sendJson(response, 405, { error: "Method not allowed." });
      }
    } catch (error) {
      sendJson(response, 400, { error: error.message || "Request failed." });
    }
  });

  simulation.start();
  server.on("close", simulation.stop);
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const server = createAppServer();
  server.listen(port, () => {
    console.log(`AMR Fleet Control is running at http://localhost:${port}`);
  });
}

module.exports = { createAppServer };
