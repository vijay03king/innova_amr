# innova_amr
AMR Warehouse
# Innova AMR Fleet Control

A self-contained, software-only autonomous mobile robot (AMR) fleet simulation
for a warehouse. It includes a real-time isometric warehouse view, mission
control, robot fleet monitoring, inventory racks, route planning, simulated
sensors, obstacle avoidance, and battery management.

> **Simulation only:** This project does not connect to physical robots,
> certified safety scanners, or industrial control equipment. Do not use it to
> control real machinery.

## Run locally

Requirements: Node.js 18 or newer. No packages, API keys, cloud accounts, or
external AI services are required.

```powershell
npm start
```

Open [http://localhost:3000](http://localhost:3000) in a browser. The server
listens on the available network interface and saves demo state to
`data/warehouse-state.json`.
Run the automated checks with:

```powershell
npm test
```

## Operator workspaces

- **Overview:** fleet health, mission activity, alerts, and operational metrics.
- **Warehouse Simulation:** full-width warehouse scene with selectable top-down
  2D and isometric 3D-style views, rack locations, robots, shared
  routes, workers/forklifts, sensor detections, and obstacle scenario controls.
- **Mission Control:** create, prioritize, search, and cancel material missions.
- **Robot Fleet:** per-robot status, battery, task, route, and controls.
- **Analytics:** completed work, replans, yields, deadlock recoveries, and
  battery summaries.

The warehouse is rendered as an interactive SVG scene in a top-down 2D view or
an isometric 3D-style view. It is a 2D-coordinate simulation, not a WebGL or
physics simulation.

## Simulation capabilities

1. **Navigation and mapping:** grid-based A\* pathfinding through a mapped
   warehouse while treating racks and their AMR clearance margins as impassable.
   Rack pickups and deliveries use clear side approaches.
2. **Dynamic obstacle avoidance:** moving simulated workers and forklifts are
   predicted along robot routes; robots recalculate a clear route and rejoin it
   when possible.
3. **Route planning:** A\* selects paths around racks and obstacles. Mission
   dispatch estimates travel energy for pickup, delivery, and the next charger
   trip before assigning an eligible robot.
4. **Fleet coordination:** four simulated AMRs share robot positions, missions,
   routes, time-based corridor reservations, and priority. At predicted route conflicts, mission priority wins;
   ties use distance to the active destination, then robot ID. The yielding AMR
   uses a passing bay and rejoins its route after the corridor clears.
5. **Material handling:** simulated inventory slots and pickup/delivery stages
   support putaway, line replenishment, outbound dispatch, and rack-to-rack
   transfer missions. Stock and slot capacity are reserved to prevent
   overbooking.
6. **Collision and deadlock recovery:** robot and obstacle positions are
   checked during movement; blocked routes are recalculated and persistent
   waits trigger recovery behavior.
7. **Battery-aware missions:** travel consumes simulated battery. Mission
   assignment requires an estimated energy reserve; low-battery robots are
   routed to charging, and unfinished work can be reassigned before pickup.
   Completed robots select and return to an unoccupied parking bay. Two charging
   stations are reserved independently; extra robots wait at a passing bay and
   are assigned by battery urgency when a station becomes free.
8. **Fleet monitoring:** live status, mission queues, sensor tracks, route and
   battery information, events, and fleet metrics are streamed to the dashboard.

LiDAR and camera readings are **synthetic observations** generated from the
simulated obstacle positions, robot heading, and configured sensor ranges.
Sensor fusion combines their detections; there are no physical sensor drivers.
The “AI” in this demo is deterministic A\* pathfinding and rule-based dispatch
and right-of-way, not a trained or generative model.

## Mission examples

- **Putaway:** receiving dock to a rack slot.
- **Line replenishment:** a rack slot to assembly or packing.
- **Outbound dispatch:** a rack slot to shipping.
- **Storage transfer:** one rack slot to another compatible slot.

Example request:

```json
{
  "type": "putaway",
  "origin": "inbound",
  "destination": "A-01",
  "quantity": 1,
  "priority": 3
}
```

The UI omits the material selector; the planner chooses a compatible catalog
item automatically. API clients may still include `sku`. Priority is `1` (low),
`2` (normal), or `3` (high).

## API

The local Node.js server serves the UI and same-origin JSON API. Live state is
also available through Server-Sent Events.

| Method   | Endpoint                  | Purpose                                                     |
| -------- | ------------------------- | ----------------------------------------------------------- |
| `GET`    | `/api/health`             | Service health                                              |
| `GET`    | `/api/state`              | Warehouse, robots, missions, inventory, events, and metrics |
| `GET`    | `/api/events`             | Live state stream (`text/event-stream`)                     |
| `POST`   | `/api/missions`           | Validate, reserve, and dispatch or queue a mission          |
| `DELETE` | `/api/missions/:id`       | Cancel a mission before pickup                              |
| `POST`   | `/api/simulation/toggle`  | Pause or resume the simulation                              |
| `POST`   | `/api/simulation/reset`   | Restore the starting demo state                             |
| `POST`   | `/api/scenarios/obstacle` | Add a moving `person` or `vehicle`                          |
| `POST`   | `/api/robots/:id/control` | Pause, resume, return to charge, or return to parking       |

Robot control request example:

```json
{ "action": "return-to-charge" }
```

## Project layout

- `server.js` - HTTP server, static assets, and REST/SSE API
- `server/world.js` - warehouse map, inventory, obstacles, and initial fleet
- `server/planner.js` - A\* pathfinder, mission validation, battery estimates,
  reservations, dispatch, and right-of-way ranking
- `server/simulation.js` - movement, synthetic sensors, dynamic avoidance,
  yielding, charging, parking, and events
- `server/database.js` - local JSON state persistence
- `public/` - responsive operator dashboard and switchable warehouse views
- `tests/` - Node.js built-in test suite

## Production boundary

This hackathon prototype is not a production robotics stack. Physical deployment
would additionally require robotics middleware (such as ROS 2), hardware
drivers, validated safety and emergency-stop systems, secure operator
authentication, and a production database. No API key is used by this demo.

## Deploy a public demo

The simulator needs a continuously running Node.js server for its movement
ticks and live event stream. Deploy the backend to Render and the static
dashboard to Vercel:

1. Push the project to the `main` branch on GitHub.
2. In Render, create a Blueprint from the repository. `render.yaml` runs the
   test suite, starts the server, and checks `/api/health`.
3. In Vercel, import the same repository, set **Root Directory** to `public`,
   select **Other**, and leave the build command empty.
4. Copy the Render service URL into `public/config.js` as
   `window.AMR_API_BASE_URL`, then commit and push that change. Vercel will
   redeploy the dashboard.
5. In Render, set `CORS_ORIGINS` to the exact Vercel production URL, then
   redeploy the backend.

The Render free service may sleep when unused, so the first visit after
inactivity can take a short time to wake up. This demo has no authentication;
anyone who can reach the backend can interact with its simulated fleet.
