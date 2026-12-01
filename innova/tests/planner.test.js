const test = require("node:test");
const assert = require("node:assert/strict");
const {
  cancelMission,
  createMission,
  dispatchQueued,
  findPath,
  pathIsRackClear,
} = require("../server/planner");
const {
  createInitialState,
  hydrateState,
  WAREHOUSE,
} = require("../server/world");
const { createSimulation } = require("../server/simulation");

function missionInput(overrides = {}) {
  return {
    type: "putaway",
    origin: "inbound",
    destination: "A-01",
    sku: "BOX-101",
    quantity: 1,
    priority: 2,
    ...overrides,
  };
}

test("faster default robot speeds apply to saved simulation states", () => {
  const saved = createInitialState();
  saved.robots[0].speed = 10;
  saved.robots[0].battery = 52;
  const hydrated = hydrateState(saved);
  assert.equal(hydrated.robots[0].speed, 30);
  assert.equal(hydrated.robots[0].battery, 52);
});

test("AMR motion uses the faster speed on simulation ticks", () => {
  const state = createInitialState();
  state.obstacles = [];
  const mission = createMission(state, missionInput());
  const robot = state.robots.find((item) => item.id === mission.robotId);
  const simulation = createSimulation(state, () => {});

  simulation.tick();
  simulation.tick();
  assert.equal(robot.speed, 30);
  assert.equal(robot.y, 310);
});

test("path planner routes around warehouse racks", () => {
  const path = findPath({ x: 80, y: 120 }, { x: 380, y: 320 });
  assert.ok(path.length > 0);
  assert.equal(pathIsRackClear({ x: 80, y: 120 }, path), true);
  for (const point of path) {
    for (const rack of WAREHOUSE.obstacles) {
      const insideRack =
        point.x >= rack.x - 12 &&
        point.x <= rack.x + rack.width + 12 &&
        point.y >= rack.y - 12 &&
        point.y <= rack.y + rack.height + 12;
      assert.equal(insideRack, false);
    }
  }
});

test("every pickup and delivery location has a rack-safe approach route", () => {
  for (const origin of WAREHOUSE.locations) {
    for (const destination of WAREHOUSE.locations) {
      if (origin.id === destination.id) continue;
      const path = findPath(origin, destination);
      assert.ok(path.length > 0, `${origin.id} cannot reach ${destination.id}`);
      assert.equal(
        pathIsRackClear(origin, path),
        true,
        `${origin.id} route crosses rack on way to ${destination.id}`,
      );
    }
  }
});

test("putaway mission reserves a rack slot and dispatches a battery-eligible robot", () => {
  const state = createInitialState();
  const mission = createMission(state, missionInput());
  assert.equal(mission.status, "assigned");
  assert.ok(mission.robotId);
  assert.equal(
    state.inventory.find((slot) => slot.slotId === "A-01").reservedSpace,
    1,
  );
  assert.ok(
    state.robots.find((robot) => robot.id === mission.robotId).route.length > 0,
  );
  assert.ok(mission.estimatedBatteryUse > 0);
});

test("mission form can omit material and the planner chooses a compatible catalog item", () => {
  const state = createInitialState();
  const mission = createMission(state, missionInput({ sku: undefined }));
  assert.equal(mission.sku, "BOX-101");
  assert.equal(mission.itemName, "Carton · Box 101");
  assert.equal(mission.status, "assigned");
});

test("storage pickup reserves stock and rejects insufficient quantity", () => {
  const state = createInitialState();
  const mission = createMission(
    state,
    missionInput({
      type: "dispatch",
      origin: "A-02",
      destination: "outbound",
      sku: "MTR-204",
      quantity: 2,
    }),
  );
  assert.equal(mission.status, "assigned");
  assert.equal(
    state.inventory.find((slot) => slot.slotId === "A-02").reserved,
    2,
  );
  assert.throws(
    () =>
      createMission(
        state,
        missionInput({
          type: "dispatch",
          origin: "A-02",
          destination: "outbound",
          sku: "MTR-204",
          quantity: 2,
        }),
      ),
    /enough unreserved stock/,
  );
});

test("mission creation rejects unsupported locations, items, and priorities", () => {
  const state = createInitialState();
  assert.throws(
    () => createMission(state, missionInput({ origin: "unknown" })),
    /valid pickup/,
  );
  assert.throws(
    () =>
      createMission(
        state,
        missionInput({ type: "dispatch", origin: "inbound" }),
      ),
    /require a supported/,
  );
  assert.throws(
    () => createMission(state, missionInput({ sku: "UNKNOWN" })),
    /valid material/,
  );
  assert.throws(
    () => createMission(state, missionInput({ priority: 5 })),
    /priority must be/i,
  );
});

test("high-priority queued missions are dispatched before older low-priority missions", () => {
  const state = createInitialState();
  state.robots.forEach((robot) => {
    robot.status = "paused";
  });
  const low = createMission(
    state,
    missionInput({ destination: "A-01", priority: 1 }),
  );
  const high = createMission(
    state,
    missionInput({ destination: "C-01", priority: 3 }),
  );
  assert.equal(low.status, "queued");
  assert.equal(high.status, "queued");
  state.robots[0].status = "idle";
  dispatchQueued(state);
  assert.equal(high.status, "assigned");
});

test("cancelling an assigned mission releases rack reservations", () => {
  const state = createInitialState();
  const mission = createMission(
    state,
    missionInput({
      type: "transfer",
      origin: "A-02",
      destination: "D-01",
      sku: "MTR-204",
    }),
  );
  assert.equal(mission.status, "assigned");
  cancelMission(state, mission.id);
  assert.equal(mission.status, "cancelled");
  assert.equal(
    state.inventory.find((slot) => slot.slotId === "A-02").reserved,
    0,
  );
  assert.equal(
    state.inventory.find((slot) => slot.slotId === "D-01").reservedSpace,
    0,
  );
});

test("battery-ineligible missions remain queued", () => {
  const state = createInitialState();
  state.robots.forEach((robot) => {
    robot.battery = 22;
  });
  const mission = createMission(
    state,
    missionInput({
      type: "dispatch",
      origin: "A-02",
      destination: "outbound",
      sku: "MTR-204",
    }),
  );
  assert.equal(mission.status, "queued");
  assert.equal(mission.robotId, null);
});

test("idle robots automatically charge when queued work is blocked only by battery", () => {
  const state = createInitialState();
  state.obstacles = [];
  state.robots.forEach((robot) => {
    robot.battery = 30;
  });
  const mission = createMission(state, missionInput());
  assert.equal(mission.status, "queued");

  createSimulation(state, () => {}).tick();

  const chargingRobot = state.robots.find((robot) => robot.phase === "charge");
  assert.ok(chargingRobot);
  assert.equal(
    state.robots.filter(
      (robot) => robot.phase === "charge" || robot.status === "charging",
    ).length,
    1,
  );
  assert.ok(chargingRobot.returnTarget);
  assert.ok(["enroute", "charging"].includes(chargingRobot.status));
  assert.ok(
    state.events.some((event) =>
      event.message.includes("charging before dispatching"),
    ),
  );
});

test("robots replan before a predicted obstacle reaches their route", () => {
  const state = createInitialState();
  state.obstacles = [];
  const robot = state.robots[0];
  const destination = WAREHOUSE.stations.find(
    (station) => station.id === "outbound",
  );
  robot.phase = "delivery";
  robot.status = "enroute";
  robot.missionId = "JOB-TEST";
  robot.route = findPath(robot, destination);
  robot.routeIndex = 0;
  state.missions.push({
    id: robot.missionId,
    type: "dispatch",
    origin: "A-02",
    destination: "outbound",
    priority: 2,
    status: "in-progress",
    pickedUp: true,
  });
  const hazardPoint = robot.route.find(
    (point, index) => index > 4 && point.x >= 320 && point.x <= 680,
  );
  assert.ok(hazardPoint);
  state.obstacles.push({
    id: "worker-test",
    label: "Test worker",
    x: hazardPoint.x,
    y: hazardPoint.y,
    vx: 0,
    radius: 25,
    kind: "person",
  });

  createSimulation(state, () => {}).tick();
  assert.ok(robot.replanCount > 0);
  assert.equal(robot.status, "avoiding");
  assert.ok(state.events.some((event) => event.message.includes("predicted")));
});

test("a robot reroutes around a stationary AMR blocking its aisle", () => {
  const state = createInitialState();
  state.obstacles = [];
  const [movingRobot, parkedRobot] = state.robots;
  movingRobot.x = 380;
  movingRobot.y = 220;
  movingRobot.route = [
    { x: 380, y: 260 },
    { x: 380, y: 300 },
    { x: 380, y: 320 },
  ];
  movingRobot.routeIndex = 0;
  movingRobot.status = "enroute";
  movingRobot.phase = "delivery";
  movingRobot.missionId = "JOB-PARKED-BLOCKER";
  parkedRobot.x = 360;
  parkedRobot.y = 280;
  parkedRobot.status = "idle";
  state.robots.slice(2).forEach((robot) => {
    robot.status = "paused";
  });
  state.missions.push({
    id: movingRobot.missionId,
    origin: "A-01",
    destination: "assembly",
    priority: 2,
    status: "in-progress",
    pickedUp: true,
  });

  createSimulation(state, () => {}).tick();

  assert.equal(movingRobot.status, "avoiding");
  assert.ok(movingRobot.replanCount > 0);
  assert.ok(
    state.events.some((event) => event.message.includes("stationary AMR")),
  );
});

test("a lower-priority robot yields to a shared corridor route and rejoins after clearance", () => {
  const state = createInitialState();
  state.obstacles = [];
  const [priorityRobot, yieldingRobot] = state.robots;
  priorityRobot.x = 100;
  priorityRobot.y = 320;
  priorityRobot.speed = 20;
  priorityRobot.route = [
    { x: 140, y: 320 },
    { x: 180, y: 320 },
    { x: 220, y: 320 },
  ];
  priorityRobot.routeIndex = 0;
  priorityRobot.status = "enroute";
  priorityRobot.phase = "delivery";
  priorityRobot.missionId = "JOB-HIGH";
  yieldingRobot.x = 220;
  yieldingRobot.y = 320;
  yieldingRobot.speed = 20;
  yieldingRobot.route = [
    { x: 180, y: 320 },
    { x: 140, y: 320 },
    { x: 100, y: 320 },
  ];
  yieldingRobot.routeIndex = 0;
  yieldingRobot.status = "enroute";
  yieldingRobot.phase = "delivery";
  yieldingRobot.missionId = "JOB-LOW";
  state.missions.push(
    {
      id: "JOB-HIGH",
      origin: "inbound",
      destination: "outbound",
      priority: 3,
      status: "in-progress",
    },
    {
      id: "JOB-LOW",
      origin: "outbound",
      destination: "inbound",
      priority: 1,
      status: "in-progress",
    },
  );
  const simulation = createSimulation(state, () => {});

  simulation.tick();
  assert.ok(
    state.routeReservations.some(
      (reservation) => reservation.robotId === priorityRobot.id,
    ),
  );
  assert.ok(
    state.routeReservations.some(
      (reservation) => reservation.robotId === yieldingRobot.id,
    ),
  );
  assert.equal(yieldingRobot.traffic?.winnerId, priorityRobot.id);
  assert.ok(["yielding", "waiting"].includes(yieldingRobot.status));

  priorityRobot.routeIndex = yieldingRobot.traffic.winnerRouteIndex + 1;
  for (let tick = 0; tick < 40 && yieldingRobot.traffic; tick++)
    simulation.tick();
  assert.equal(yieldingRobot.traffic, null);
  assert.ok(yieldingRobot.route.length > 0);
});

test("parking returns an idle robot to its assigned bay", () => {
  const state = createInitialState();
  const simulation = createSimulation(state, () => {});
  simulation.controlRobot("AMR-01", "return-to-parking");
  const robot = state.robots.find((item) => item.id === "AMR-01");
  assert.equal(robot.phase, null);
  assert.equal(robot.parkingBayId, "bay-west");
  for (let tick = 0; tick < 40 && robot.status !== "idle"; tick++)
    simulation.tick();
  assert.equal(robot.status, "idle");
  assert.equal(robot.phase, null);
  assert.ok(Math.hypot(robot.x - 100, robot.y - 320) < 20);
});

test("return-to-parking releases a queued charging request and its traffic hold", () => {
  const state = createInitialState();
  state.obstacles = [];
  const robot = state.robots[0];
  robot.phase = "charge";
  robot.status = "waiting";
  robot.returnTarget = null;
  robot.chargeQueueBayId = "hold-west";
  robot.traffic = { mode: "waiting", bayId: "hold-west", winnerId: "AMR-02" };
  const simulation = createSimulation(state, () => {});

  const result = simulation.controlRobot(robot.id, "return-to-parking");
  const updatedRobot = result.robots.find((item) => item.id === robot.id);

  assert.ok([null, "parking"].includes(updatedRobot.phase));
  assert.equal(updatedRobot.status, "idle");
  assert.equal(updatedRobot.traffic, null);
  assert.equal(updatedRobot.chargeQueueBayId, null);
  assert.ok(updatedRobot.parkingBayId || updatedRobot.returnTarget);
});

test("an idle robot without a home bay is routed to a free parking bay", () => {
  const state = createInitialState();
  state.obstacles = [];
  const robot = state.robots[0];
  robot.x = 500;
  robot.y = 320;
  robot.parkingBayId = null;
  for (const other of state.robots.slice(1)) {
    other.status = "paused";
    other.parkingBayId = null;
  }
  const simulation = createSimulation(state, () => {});

  const updated = simulation.controlRobot(robot.id, "return-to-parking");
  assert.equal(updated.robots[0].phase, "parking");
  assert.equal(updated.robots[0].returnTarget, "bay-west");
  for (let tick = 0; tick < 40 && robot.status !== "idle"; tick++)
    simulation.tick();
  assert.equal(robot.status, "idle");
  assert.equal(robot.parkingBayId, "bay-west");
});

test("sensor fusion publishes nearby worker detections to other robots", () => {
  const state = createInitialState();
  const simulation = createSimulation(state, () => {});
  simulation.tick();
  const robot = state.robots[1];
  const worker = robot.sensors.tracks.find((track) => track.id === "worker-1");
  assert.ok(worker);
  assert.ok(worker.sources.includes("lidar"));
  assert.ok(worker.sources.includes("camera"));
  assert.ok(worker.distance > 0);
});

test("scenario controls add supported moving obstacles", () => {
  const state = createInitialState();
  const simulation = createSimulation(state, () => {});
  const updated = simulation.addObstacle("person");
  assert.equal(updated.obstacles.at(-1).kind, "person");
  assert.throws(() => simulation.addObstacle("unknown"));
});

test("return-to-charge sends a robot toward the charging station", () => {
  const state = createInitialState();
  const simulation = createSimulation(state, () => {});
  const updated = simulation.controlRobot("AMR-01", "return-to-charge");
  const robot = updated.robots.find((item) => item.id === "AMR-01");
  assert.equal(robot.phase, "charge");
  assert.equal(robot.status, "enroute");
  assert.ok(robot.route.length > 0);
});

test("charger reservations allocate both stations before routing another robot to a queue bay", () => {
  const state = createInitialState();
  const simulation = createSimulation(state, () => {});
  simulation.controlRobot("AMR-01", "return-to-charge");
  simulation.controlRobot("AMR-02", "return-to-charge");
  simulation.controlRobot("AMR-03", "return-to-charge");
  state.robots[3].battery = 15;
  simulation.controlRobot("AMR-04", "return-to-charge");

  const firstTwo = state.robots.slice(0, 2);
  assert.deepEqual(
    new Set(firstTwo.map((robot) => robot.returnTarget)),
    new Set(["charger-west", "charger-east"]),
  );
  const queued = state.robots[2];
  assert.equal(queued.phase, "charge");
  assert.equal(queued.returnTarget, null);
  assert.ok(queued.chargeQueueBayId);

  const released = state.robots[0];
  released.phase = null;
  released.returnTarget = null;
  released.status = "idle";
  released.route = [];
  released.routeIndex = 0;
  simulation.tick();
  assert.equal(state.robots[3].returnTarget, "charger-west");
  assert.equal(queued.returnTarget, null);
});
