const { CATALOG, LOCATIONS, WAREHOUSE, addEvent } = require("./world");

const COLS = WAREHOUSE.width / WAREHOUSE.grid;
const ROWS = WAREHOUSE.height / WAREHOUSE.grid;
const BATTERY_PER_METER = 0.015;
const BATTERY_RESERVE = 20;
const TRAFFIC_HORIZON = 900;
const RACK_CLEARANCE = 18;
const ROBOT_RADIUS = 18;

const MISSION_TYPES = {
  putaway: {
    label: "Putaway",
    origin: ["dock"],
    originIds: ["inbound"],
    destination: ["storage"],
  },
  replenish: {
    label: "Line replenishment",
    origin: ["storage"],
    destination: ["station"],
    destinationIds: ["assembly", "packing"],
  },
  dispatch: {
    label: "Outbound dispatch",
    origin: ["storage"],
    destination: ["dock"],
    destinationIds: ["outbound"],
  },
  transfer: {
    label: "Storage transfer",
    origin: ["storage"],
    destination: ["storage"],
  },
};

function toCell(point) {
  return {
    x: Math.max(0, Math.min(COLS - 1, Math.floor(point.x / WAREHOUSE.grid))),
    y: Math.max(0, Math.min(ROWS - 1, Math.floor(point.y / WAREHOUSE.grid))),
  };
}

function segmentIntersectsRectangle(
  start,
  end,
  rectangle,
  clearance = RACK_CLEARANCE,
) {
  const minX = rectangle.x - clearance;
  const maxX = rectangle.x + rectangle.width + clearance;
  const minY = rectangle.y - clearance;
  const maxY = rectangle.y + rectangle.height + clearance;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  let low = 0;
  let high = 1;
  const clips = [
    [-dx, start.x - minX],
    [dx, maxX - start.x],
    [-dy, start.y - minY],
    [dy, maxY - start.y],
  ];
  for (const [direction, offset] of clips) {
    if (Math.abs(direction) < Number.EPSILON) {
      if (offset < 0) return false;
      continue;
    }
    const ratio = offset / direction;
    if (direction < 0) low = Math.max(low, ratio);
    else high = Math.min(high, ratio);
    if (low > high) return false;
  }
  return true;
}

function pointSegmentDistance(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const ratio = lengthSquared
    ? Math.max(
        0,
        Math.min(
          1,
          ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared,
        ),
      )
    : 0;
  return Math.hypot(
    point.x - (start.x + ratio * dx),
    point.y - (start.y + ratio * dy),
  );
}

function segmentIsClear(start, end, movingObstacles) {
  return (
    !WAREHOUSE.obstacles.some((rack) =>
      segmentIntersectsRectangle(start, end, rack),
    ) &&
    !movingObstacles.some(
      (obstacle) =>
        pointSegmentDistance(obstacle, start, end) <
        obstacle.radius + ROBOT_RADIUS,
    )
  );
}

function pathIsRackClear(start, path) {
  let previous = start;
  for (const point of path) {
    if (
      WAREHOUSE.obstacles.some((rack) =>
        segmentIntersectsRectangle(previous, point, rack),
      )
    )
      return false;
    previous = point;
  }
  return true;
}

function toPoint(cell) {
  return {
    x: cell.x * WAREHOUSE.grid + WAREHOUSE.grid / 2,
    y: cell.y * WAREHOUSE.grid + WAREHOUSE.grid / 2,
  };
}

function pathDistance(start, path) {
  let distance = 0;
  let prior = start;
  for (const point of path) {
    distance += Math.hypot(point.x - prior.x, point.y - prior.y);
    prior = point;
  }
  return distance;
}

function isBlocked(cell, movingObstacles, reservations) {
  const point = toPoint(cell);
  const inRack = WAREHOUSE.obstacles.some(
    (rack) =>
      point.x >= rack.x - RACK_CLEARANCE &&
      point.x <= rack.x + rack.width + RACK_CLEARANCE &&
      point.y >= rack.y - RACK_CLEARANCE &&
      point.y <= rack.y + rack.height + RACK_CLEARANCE,
  );
  if (inRack) return true;

  if (
    movingObstacles.some(
      (obstacle) =>
        Math.hypot(point.x - obstacle.x, point.y - obstacle.y) <
        obstacle.radius + ROBOT_RADIUS,
    )
  )
    return true;

  return reservations.some(
    (reservation) => reservation.x === cell.x && reservation.y === cell.y,
  );
}

function findPath(start, goal, movingObstacles = [], reservations = []) {
  if (!start || !goal) return [];
  const first = toCell(start);
  const key = ({ x, y }) => `${x},${y}`;
  const startKey = key(first);
  if (Math.hypot(start.x - goal.x, start.y - goal.y) < 1) return [];
  const goals = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const cell = { x, y };
      const point = toPoint(cell);
      if (Math.hypot(point.x - goal.x, point.y - goal.y) > WAREHOUSE.grid * 1.6)
        continue;
      if (isBlocked(cell, movingObstacles, reservations)) continue;
      if (!segmentIsClear(point, goal, movingObstacles)) continue;
      goals.push(cell);
    }
  }
  if (!goals.length) return [];
  const goalKeys = new Set(goals.map(key));
  const open = [first];
  const cameFrom = new Map();
  const cost = new Map([[startKey, 0]]);
  const heuristic = (cell) =>
    Math.min(
      ...goals.map(
        (candidate) =>
          Math.abs(cell.x - candidate.x) + Math.abs(cell.y - candidate.y),
      ),
    );
  const closed = new Set();
  const directions = [
    { x: 1, y: 0 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
    { x: 0, y: -1 },
  ];

  while (open.length) {
    open.sort(
      (a, b) =>
        cost.get(key(a)) + heuristic(a) - cost.get(key(b)) - heuristic(b),
    );
    const current = open.shift();
    const currentKey = key(current);
    if (goalKeys.has(currentKey)) {
      const path = [current];
      let cursor = currentKey;
      while (cameFrom.has(cursor)) {
        cursor = cameFrom.get(cursor);
        const [x, y] = cursor.split(",").map(Number);
        path.unshift({ x, y });
      }
      const points = path.map(toPoint);
      const firstPoint = points[0];
      if (
        isBlocked(first, movingObstacles, reservations) ||
        !segmentIsClear(start, firstPoint, movingObstacles)
      )
        points.shift();
      points.push({ x: goal.x, y: goal.y });
      return pathIsRackClear(start, points) ? points : [];
    }
    if (closed.has(currentKey)) continue;
    closed.add(currentKey);

    for (const direction of directions) {
      const next = { x: current.x + direction.x, y: current.y + direction.y };
      if (next.x < 0 || next.x >= COLS || next.y < 0 || next.y >= ROWS)
        continue;
      const nextKey = key(next);
      if (
        closed.has(nextKey) ||
        (!goalKeys.has(nextKey) &&
          isBlocked(next, movingObstacles, reservations))
      )
        continue;
      if (
        currentKey === startKey &&
        !segmentIsClear(start, toPoint(next), movingObstacles)
      )
        continue;
      if (
        movingObstacles.some(
          (obstacle) =>
            pointSegmentDistance(obstacle, toPoint(current), toPoint(next)) <
            obstacle.radius + ROBOT_RADIUS,
        )
      )
        continue;
      const nextCost = cost.get(currentKey) + 1;
      if (nextCost >= (cost.get(nextKey) ?? Infinity)) continue;
      cameFrom.set(nextKey, currentKey);
      cost.set(nextKey, nextCost);
      open.push(next);
    }
  }
  return [];
}

function locationById(id) {
  return LOCATIONS.find((location) => location.id === id);
}

function catalogItem(sku) {
  return CATALOG.find((item) => item.sku === sku);
}

function slotById(state, id) {
  return state.inventory.find((slot) => slot.slotId === id);
}

function validateMission(state, input) {
  const type = MISSION_TYPES[input.type];
  const origin = locationById(input.origin);
  const destination = locationById(input.destination);
  if (!type) throw new Error("Choose a supported mission type.");
  if (!origin || !destination)
    throw new Error("Choose valid pickup and delivery locations.");
  if (origin.id === destination.id)
    throw new Error("Pickup and delivery locations must be different.");
  if (
    !type.origin.includes(origin.kind) ||
    !type.destination.includes(destination.kind) ||
    (type.originIds && !type.originIds.includes(origin.id)) ||
    (type.destinationIds && !type.destinationIds.includes(destination.id))
  ) {
    throw new Error(
      `${type.label} missions require a supported pickup and delivery location.`,
    );
  }

  const source = origin.kind === "storage" ? slotById(state, origin.id) : null;
  const destinationSlot =
    destination.kind === "storage" ? slotById(state, destination.id) : null;
  const sku =
    input.sku || source?.sku || destinationSlot?.sku || CATALOG[0].sku;
  const item = catalogItem(sku);
  const quantity = Number(input.quantity);
  const priority = Number(input.priority);
  if (!item) throw new Error("Choose a valid material from the item catalog.");
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 8) {
    throw new Error("Quantity must be a whole number between 1 and 8.");
  }
  if (!Number.isInteger(priority) || priority < 1 || priority > 3) {
    throw new Error("Priority must be 1 (low), 2 (normal), or 3 (high).");
  }

  if (
    source &&
    (source.sku !== item.sku || source.quantity - source.reserved < quantity)
  ) {
    throw new Error(
      "The selected rack slot does not have enough unreserved stock.",
    );
  }
  if (destinationSlot) {
    const usedSpace = destinationSlot.quantity + destinationSlot.reservedSpace;
    if (destinationSlot.quantity && destinationSlot.sku !== item.sku) {
      throw new Error(
        "Choose an empty rack slot or one storing this same item.",
      );
    }
    if (usedSpace + quantity > destinationSlot.capacity) {
      throw new Error(
        "The destination rack slot does not have enough capacity.",
      );
    }
  }

  return {
    type,
    origin,
    destination,
    item,
    quantity,
    priority,
    source,
    destinationSlot,
  };
}

function missionTarget(mission, phase) {
  return locationById(
    phase === "pickup" ? mission.origin : mission.destination,
  );
}

function reserveMissionSlots(state, mission) {
  if (!mission.reservationsReleased) return true;
  const source = state.inventory.find((slot) => slot.slotId === mission.origin);
  const destination = state.inventory.find(
    (slot) => slot.slotId === mission.destination,
  );
  if (
    source &&
    (source.sku !== mission.sku ||
      source.quantity - source.reserved < mission.quantity)
  )
    return false;
  if (
    destination &&
    ((destination.quantity && destination.sku !== mission.sku) ||
      destination.quantity + destination.reservedSpace + mission.quantity >
        destination.capacity)
  )
    return false;
  if (source) source.reserved += mission.quantity;
  if (destination) destination.reservedSpace += mission.quantity;
  mission.reservationsReleased = false;
  return true;
}

function missionPlan(state, robot, mission) {
  const origin = locationById(mission.origin);
  const destination = locationById(mission.destination);
  if (!origin || !destination) return null;
  const stationaryRobots = state.robots
    .filter(
      (other) =>
        other.id !== robot.id &&
        ["idle", "charging", "waiting"].includes(other.status),
    )
    .map((other) => ({ x: other.x, y: other.y, radius: 28 }));
  const blockers = [...state.obstacles, ...stationaryRobots];
  const pickupRoute = findPath(robot, origin, blockers);
  const deliveryRoute = findPath(origin, destination, blockers);
  const chargerRoutes = WAREHOUSE.stations
    .filter((station) => station.kind === "charging")
    .map((station) => ({
      station,
      route: findPath(destination, station, blockers),
    }))
    .filter((candidate) => candidate.route.length)
    .sort(
      (a, b) =>
        pathDistance(destination, a.route) - pathDistance(destination, b.route),
    );
  const chargingRoute = chargerRoutes[0];
  if (!pickupRoute.length || !deliveryRoute.length || !chargingRoute)
    return null;
  const pickupDistance = pathDistance(robot, pickupRoute);
  const deliveryDistance = pathDistance(origin, deliveryRoute);
  const chargingDistance = pathDistance(destination, chargingRoute.route);
  const distance = pickupDistance + deliveryDistance + chargingDistance;
  return {
    pickupRoute,
    pickupDistance,
    deliveryRoute,
    chargingRoute,
    distance,
    requiredBattery: distance * BATTERY_PER_METER + BATTERY_RESERVE,
  };
}

function canSafelyRunMission(state, robot, mission) {
  const plan = missionPlan(state, robot, mission);
  return Boolean(plan && robot.battery >= plan.requiredBattery + 8);
}

function dispatchQueued(state) {
  const queued = state.missions
    .filter((mission) => mission.status === "queued")
    .sort(
      (a, b) =>
        b.priority - a.priority || a.createdAt.localeCompare(b.createdAt),
    );

  for (const mission of queued) {
    if (!reserveMissionSlots(state, mission)) continue;
    const candidates = state.robots
      .filter(
        (robot) => robot.status === "idle" && robot.battery > BATTERY_RESERVE,
      )
      .map((robot) => {
        const plan = missionPlan(state, robot, mission);
        return {
          robot,
          plan,
        };
      })
      .filter(
        (candidate) =>
          candidate.plan &&
          candidate.robot.battery >= candidate.plan.requiredBattery + 8,
      )
      .sort(
        (a, b) =>
          a.plan.pickupDistance - b.plan.pickupDistance ||
          a.robot.id.localeCompare(b.robot.id),
      );

    if (!candidates.length) continue;
    const { robot, plan } = candidates[0];
    mission.status = "assigned";
    mission.robotId = robot.id;
    mission.startedAt = new Date().toISOString();
    mission.estimatedBatteryUse =
      Math.round((plan.requiredBattery - BATTERY_RESERVE) * 10) / 10;
    robot.missionId = mission.id;
    robot.phase = "pickup";
    robot.route = plan.pickupRoute;
    robot.routeIndex = 0;
    robot.traffic = null;
    robot.parkingBayId = null;
    robot.status = "enroute";
    addEvent(
      state,
      `${robot.name} assigned ${mission.id} (${mission.priorityLabel}); planned energy ${mission.estimatedBatteryUse}%.`,
      "info",
      {
        robotId: robot.id,
        missionId: mission.id,
      },
    );
  }
}

function createMission(state, input) {
  const {
    type,
    origin,
    destination,
    item,
    quantity,
    priority,
    source,
    destinationSlot,
  } = validateMission(state, input);
  const mission = {
    id: `JOB-${String(state.nextMissionNumber++).padStart(3, "0")}`,
    type: input.type,
    typeLabel: type.label,
    origin: origin.id,
    originName: origin.name,
    destination: destination.id,
    destinationName: destination.name,
    sku: item.sku,
    itemName: item.name,
    quantity,
    priority,
    priorityLabel: ["", "Low", "Normal", "High"][priority],
    status: "queued",
    robotId: null,
    pickedUp: false,
    reservationsReleased: false,
    createdAt: new Date().toISOString(),
  };
  if (source) source.reserved += quantity;
  if (destinationSlot) destinationSlot.reservedSpace += quantity;
  state.missions.unshift(mission);
  dispatchQueued(state);
  return mission;
}

function cancelMission(state, id) {
  const mission = state.missions.find((item) => item.id === id);
  if (!mission) throw new Error("Mission not found.");
  if (mission.status === "completed" || mission.status === "cancelled") {
    throw new Error("This mission is already finished.");
  }
  if (mission.pickedUp)
    throw new Error(
      "A mission cannot be cancelled after its load has been picked up.",
    );

  const source = state.inventory.find((slot) => slot.slotId === mission.origin);
  const destination = state.inventory.find(
    (slot) => slot.slotId === mission.destination,
  );
  if (source) source.reserved = Math.max(0, source.reserved - mission.quantity);
  if (destination)
    destination.reservedSpace = Math.max(
      0,
      destination.reservedSpace - mission.quantity,
    );
  mission.reservationsReleased = true;
  mission.status = "cancelled";
  const robot = state.robots.find((item) => item.id === mission.robotId);
  if (robot) {
    robot.missionId = null;
    robot.phase = null;
    robot.traffic = null;
    robot.route = [];
    robot.routeIndex = 0;
    robot.status = "idle";
  }
  addEvent(
    state,
    `${mission.id} cancelled by operator; rack reservations released.`,
    "warning",
    {
      missionId: mission.id,
      robotId: robot?.id,
    },
  );
  dispatchQueued(state);
  return mission;
}

function conflictPoint(robotA, robotB, horizon = TRAFFIC_HORIZON) {
  if (!robotA.route?.length || !robotB.route?.length) return null;
  const pathA = robotA.route.slice(robotA.routeIndex || 0);
  const pathB = robotB.route.slice(robotB.routeIndex || 0);
  const maxStepsA = Math.min(pathA.length, Math.ceil(horizon / WAREHOUSE.grid));
  const maxStepsB = Math.min(pathB.length, Math.ceil(horizon / WAREHOUSE.grid));
  let distanceA = 0;
  let best = null;

  for (let i = 0; i < maxStepsA; i++) {
    const priorA = i === 0 ? robotA : pathA[i - 1];
    distanceA += Math.hypot(pathA[i].x - priorA.x, pathA[i].y - priorA.y);
    let distanceB = 0;
    for (let j = 0; j < maxStepsB; j++) {
      const priorB = j === 0 ? robotB : pathB[j - 1];
      distanceB += Math.hypot(pathB[j].x - priorB.x, pathB[j].y - priorB.y);
      if (Math.hypot(pathA[i].x - pathB[j].x, pathA[i].y - pathB[j].y) > 42)
        continue;
      const etaA = distanceA / Math.max(1, robotA.speed);
      const etaB = distanceB / Math.max(1, robotB.speed);
      if (Math.abs(etaA - etaB) > 4) continue;
      const conflict = {
        x: pathA[i].x,
        y: pathA[i].y,
        indexA: i,
        indexB: j,
        etaA,
        etaB,
      };
      if (!best || Math.min(etaA, etaB) < Math.min(best.etaA, best.etaB))
        best = conflict;
    }
  }
  return best;
}

function rightOfWayRank(robot, mission) {
  const target = mission
    ? missionTarget(mission, robot.phase)
    : locationById(robot.returnTarget) ||
      WAREHOUSE.parkingBays.find((bay) => bay.id === robot.returnTarget);
  return {
    priority: mission?.priority || 0,
    progress: target
      ? Math.hypot(target.x - robot.x, target.y - robot.y)
      : Infinity,
    id: robot.id,
  };
}

function compareRightOfWay(robotA, missionA, robotB, missionB) {
  const a = rightOfWayRank(robotA, missionA);
  const b = rightOfWayRank(robotB, missionB);
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (Math.abs(a.progress - b.progress) > 1) return a.progress - b.progress;
  return a.id.localeCompare(b.id);
}

module.exports = {
  BATTERY_PER_METER,
  BATTERY_RESERVE,
  MISSION_TYPES,
  canSafelyRunMission,
  cancelMission,
  compareRightOfWay,
  conflictPoint,
  createMission,
  dispatchQueued,
  findPath,
  locationById,
  missionPlan,
  missionTarget,
  pathIsRackClear,
  pathDistance,
  toCell,
  toPoint,
  validateMission,
};
