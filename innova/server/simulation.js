const { EventEmitter } = require("node:events");
const { CATALOG, WAREHOUSE, addEvent, createInitialState } = require("./world");
const {
  BATTERY_PER_METER,
  BATTERY_RESERVE,
  canSafelyRunMission,
  compareRightOfWay,
  dispatchQueued,
  findPath,
  locationById,
  missionPlan,
  missionTarget,
  pathDistance,
} = require("./planner");

const LOOKAHEAD_SECONDS = 35;
const ROBOT_CLEARANCE = 40;
const ROBOT_RADIUS = 18;
const CHARGING_RATE = 2.2;
const CHARGED_BATTERY = 85;
const OBSTACLE_MIN_X = 320;
const OBSTACLE_MAX_X = 680;

function createSimulation(state, persist) {
  const emitter = new EventEmitter();
  let interval = null;

  function snapshot() {
    return structuredClone({
      ...state,
      warehouse: WAREHOUSE,
      catalog: CATALOG,
      stats: {
        active: state.robots.filter((robot) =>
          ["enroute", "avoiding", "yielding", "parking"].includes(robot.status),
        ).length,
        charging: state.robots.filter((robot) => robot.status === "charging")
          .length,
        chargingQueue: state.robots.filter(
          (robot) => robot.phase === "charge" && robot.status === "waiting",
        ).length,
        queued: state.missions.filter((mission) => mission.status === "queued")
          .length,
        completed: state.metrics.completedToday,
        averageBattery: Math.round(
          state.robots.reduce((sum, robot) => sum + robot.battery, 0) /
            state.robots.length,
        ),
        replans: state.metrics.totalReplans,
        yields: state.metrics.yieldCount,
        deadlocks: state.metrics.deadlockRecoveries,
      },
    });
  }

  function publish() {
    emitter.emit("state", snapshot());
  }

  function predictPosition(obstacle, secondsAhead) {
    const span = OBSTACLE_MAX_X - OBSTACLE_MIN_X;
    const raw = obstacle.x - OBSTACLE_MIN_X + obstacle.vx * secondsAhead;
    const phase = ((raw % (2 * span)) + 2 * span) % (2 * span);
    const x =
      phase <= span ? OBSTACLE_MIN_X + phase : OBSTACLE_MAX_X - (phase - span);
    return { ...obstacle, x, y: obstacle.y };
  }

  function predictRobotPosition(robot, secondsAhead) {
    let remaining = Math.max(0, robot.speed * secondsAhead);
    let position = { x: robot.x, y: robot.y };
    for (const point of robot.route.slice(robot.routeIndex || 0)) {
      const length = Math.hypot(point.x - position.x, point.y - position.y);
      if (length >= remaining) {
        const ratio = length ? remaining / length : 0;
        return {
          x: position.x + (point.x - position.x) * ratio,
          y: position.y + (point.y - position.y) * ratio,
          radius: ROBOT_CLEARANCE,
        };
      }
      remaining -= length;
      position = point;
    }
    return { x: position.x, y: position.y, radius: ROBOT_CLEARANCE };
  }

  function updateSensors() {
    for (const robot of state.robots) {
      const tracks = state.obstacles
        .map((obstacle) => {
          const distance = Math.hypot(
            obstacle.x - robot.x,
            obstacle.y - robot.y,
          );
          const bearing = Math.atan2(
            obstacle.y - robot.y,
            obstacle.x - robot.x,
          );
          let relativeBearing = bearing - robot.heading;
          while (relativeBearing > Math.PI) relativeBearing -= Math.PI * 2;
          while (relativeBearing < -Math.PI) relativeBearing += Math.PI * 2;
          const lidar = distance <= 260;
          const camera =
            distance <= 210 && Math.abs(relativeBearing) <= Math.PI * 0.65;
          if (!lidar && !camera) return null;
          return {
            id: obstacle.id,
            kind: obstacle.kind,
            label: obstacle.label,
            x: obstacle.x,
            y: obstacle.y,
            distance: Math.round(distance / 10),
            bearing: Math.round((relativeBearing * 180) / Math.PI),
            confidence: obstacle.confidence || 0.9,
            sources: [lidar && "lidar", camera && "camera"].filter(Boolean),
          };
        })
        .filter(Boolean);
      robot.sensors = {
        lidar: {
          status: "online",
          range: 260,
          detections: tracks.filter((track) => track.sources.includes("lidar"))
            .length,
        },
        camera: {
          status: "online",
          fovDegrees: 234,
          detections: tracks.filter((track) => track.sources.includes("camera"))
            .length,
        },
        fusedAt: new Date().toISOString(),
        tracks,
      };
    }
  }

  function obstacleAtRouteIndex(robot, routeIndex, distanceAhead) {
    const point = robot.route[routeIndex];
    if (!point) return null;
    let traveled = 0;
    let previous = { x: robot.x, y: robot.y };
    for (let index = robot.routeIndex || 0; index <= routeIndex; index++) {
      const next = robot.route[index];
      traveled += Math.hypot(next.x - previous.x, next.y - previous.y);
      previous = next;
    }
    const eta = traveled / Math.max(1, robot.speed);
    if (eta > LOOKAHEAD_SECONDS) return null;
    const hazards = state.obstacles.map((obstacle) =>
      predictPosition(obstacle, eta),
    );
    const hit = hazards.find(
      (hazard) =>
        Math.hypot(point.x - hazard.x, point.y - hazard.y) <
        hazard.radius + distanceAhead,
    );
    return hit ? { hazard: hit, index: routeIndex, eta } : null;
  }

  function replanAheadOfObstacle(robot, target) {
    if (!robot.route.length || state.tick - (robot.lastReplanTick || -100) < 3)
      return false;
    const lookahead = Math.min(
      robot.route.length,
      (robot.routeIndex || 0) + 24,
    );
    let conflict = null;
    for (let index = robot.routeIndex || 0; index < lookahead; index++) {
      conflict = obstacleAtRouteIndex(robot, index, 38);
      if (conflict) break;
    }
    if (!conflict) return false;

    const oldRoute = robot.route;
    const rejoinStart = Math.min(conflict.index + 2, oldRoute.length - 1);
    const futureHazards = state.obstacles.map((obstacle) =>
      predictPosition(obstacle, conflict.eta),
    );
    let chosen = null;
    for (
      let rejoinIndex = rejoinStart;
      rejoinIndex < Math.min(oldRoute.length, rejoinStart + 7);
      rejoinIndex++
    ) {
      const rejoin = oldRoute[rejoinIndex];
      if (
        futureHazards.some(
          (hazard) =>
            Math.hypot(rejoin.x - hazard.x, rejoin.y - hazard.y) <
            hazard.radius + 28,
        )
      )
        continue;
      const detour = findPath(robot, rejoin, futureHazards);
      if (!detour.length) continue;
      const distance =
        pathDistance(robot, detour) +
        pathDistance(rejoin, oldRoute.slice(rejoinIndex + 1));
      if (!chosen || distance < chosen.distance)
        chosen = { detour, distance, rejoinIndex };
    }

    if (!chosen) {
      const direct = findPath(robot, target, futureHazards);
      if (!direct.length) return false;
      chosen = {
        detour: direct,
        distance: pathDistance(robot, direct),
        rejoinIndex: oldRoute.length,
      };
      robot.route = direct;
    } else {
      robot.route = [
        ...chosen.detour,
        ...oldRoute.slice(chosen.rejoinIndex + 1),
      ];
    }
    robot.routeIndex = 0;
    robot.lastReplanTick = state.tick;
    robot.replanCount += 1;
    state.metrics.totalReplans += 1;
    robot.status = "avoiding";
    addEvent(
      state,
      `${robot.name} predicted ${conflict.hazard.label} ahead and chose the shortest clear detour.`,
      "warning",
      {
        robotId: robot.id,
        obstacleId: conflict.hazard.id,
      },
    );
    return true;
  }

  function activeMission(robot) {
    return state.missions.find((mission) => mission.id === robot.missionId);
  }

  function shouldYield(robot, winner, conflict) {
    if (
      robot.traffic ||
      robot.status === "charging" ||
      robot.status === "paused"
    )
      return false;
    const mission = activeMission(robot);
    const hasServiceRoute =
      robot.phase === "parking" || robot.phase === "charge";
    return Boolean((mission || hasServiceRoute) && conflict && winner);
  }

  function updateRouteReservations() {
    const reservations = [];
    for (const robot of state.robots) {
      if (
        !robot.route?.length ||
        !["enroute", "avoiding", "blocked", "parking"].includes(robot.status)
      )
        continue;
      let prior = { x: robot.x, y: robot.y };
      let distance = 0;
      for (
        let index = robot.routeIndex || 0;
        index < robot.route.length;
        index++
      ) {
        const point = robot.route[index];
        distance += Math.hypot(point.x - prior.x, point.y - prior.y);
        if (distance > 900) break;
        reservations.push({
          robotId: robot.id,
          missionId: robot.missionId,
          x: point.x,
          y: point.y,
          eta: distance / Math.max(1, robot.speed),
          routeIndex: index - (robot.routeIndex || 0),
        });
        prior = point;
      }
    }
    state.routeReservations = reservations;
  }

  function reservedRouteConflict(first, second) {
    const firstReservations = state.routeReservations.filter(
      (item) => item.robotId === first.id,
    );
    const secondReservations = state.routeReservations.filter(
      (item) => item.robotId === second.id,
    );
    let best = null;
    for (const a of firstReservations) {
      for (const b of secondReservations) {
        if (Math.hypot(a.x - b.x, a.y - b.y) > ROBOT_CLEARANCE) continue;
        if (Math.abs(a.eta - b.eta) > 4) continue;
        const candidate = {
          x: (a.x + b.x) / 2,
          y: (a.y + b.y) / 2,
          indexA: a.routeIndex,
          indexB: b.routeIndex,
          etaA: a.eta,
          etaB: b.eta,
        };
        if (
          !best ||
          Math.min(candidate.etaA, candidate.etaB) <
            Math.min(best.etaA, best.etaB)
        ) {
          best = candidate;
        }
      }
    }
    return best;
  }

  function selectHoldingBay(robot, excludeBayId = null) {
    const reservedBayIds = new Set(
      state.robots
        .filter((other) => other.id !== robot.id && other.traffic?.bayId)
        .map((other) => other.traffic.bayId),
    );
    const blockers = [
      ...state.obstacles,
      ...state.robots
        .filter((other) => other.id !== robot.id && other.status !== "charging")
        .map((other) => ({ x: other.x, y: other.y, radius: ROBOT_CLEARANCE })),
    ];
    return (
      WAREHOUSE.holdingBays
        .filter((bay) => bay.id !== excludeBayId && !reservedBayIds.has(bay.id))
        .filter(
          (bay) =>
            !state.robots.some(
              (other) =>
                other.id !== robot.id &&
                Math.hypot(other.x - bay.x, other.y - bay.y) < 52,
            ),
        )
        .map((bay) => ({ bay, route: findPath(robot, bay, blockers) }))
        .filter((candidate) => candidate.route.length)
        .sort(
          (a, b) =>
            pathDistance(robot, a.route) - pathDistance(robot, b.route) ||
            a.bay.id.localeCompare(b.bay.id),
        )[0] || null
    );
  }

  function startYield(robot, winner, conflict, recovering = false) {
    const selected = selectHoldingBay(robot, robot.traffic?.bayId);
    if (!selected) {
      robot.status = "waiting";
      robot.traffic = {
        mode: "waiting",
        winnerId: winner.id,
        conflictPoint: { x: conflict.x, y: conflict.y },
        rejoinIndex: conflict.indexA + 2,
        winnerRouteIndex: conflict.winnerRouteIndex,
        releaseTick: state.tick + 2,
        sinceTick: state.tick,
      };
      return;
    }

    const savedRoute = robot.traffic?.resumeRoute || robot.route;
    robot.traffic = {
      mode: "to-bay",
      winnerId: winner.id,
      conflictPoint: { x: conflict.x, y: conflict.y },
      bayId: selected.bay.id,
      sinceTick: state.tick,
      releaseTick: state.tick + 2,
      rejoinIndex: conflict.indexA + 2,
      winnerRouteIndex: conflict.winnerRouteIndex,
      resumeRoute: savedRoute.slice(robot.routeIndex || 0),
    };
    robot.route = selected.route;
    robot.routeIndex = 0;
    robot.status = "yielding";
    state.metrics.yieldCount += 1;
    addEvent(
      state,
      `${robot.name} yielding to ${winner.name}; taking ${selected.bay.name}.`,
      recovering ? "warning" : "info",
      {
        robotId: robot.id,
        yieldingTo: winner.id,
      },
    );
  }

  function coordinateTraffic() {
    const moving = state.robots.filter(
      (robot) =>
        (robot.missionId ||
          robot.phase === "parking" ||
          robot.phase === "charge") &&
        ["enroute", "avoiding", "blocked", "parking"].includes(robot.status) &&
        !robot.traffic,
    );
    for (let i = 0; i < moving.length; i++) {
      for (let j = i + 1; j < moving.length; j++) {
        const first = moving[i];
        const second = moving[j];
        const distanceNow = Math.hypot(first.x - second.x, first.y - second.y);
        const conflict =
          distanceNow < ROBOT_CLEARANCE
            ? {
                x: (first.x + second.x) / 2,
                y: (first.y + second.y) / 2,
                indexA: 0,
                indexB: 0,
                etaA: 0,
                etaB: 0,
              }
            : reservedRouteConflict(first, second);
        if (!conflict) continue;
        const firstMission = activeMission(first);
        const secondMission = activeMission(second);
        const winnerIsFirst =
          compareRightOfWay(first, firstMission, second, secondMission) <= 0;
        const winner = winnerIsFirst ? first : second;
        const loser = winnerIsFirst ? second : first;
        const loserConflict = {
          ...conflict,
          indexA: loser === first ? conflict.indexA : conflict.indexB,
          winnerRouteIndex:
            (winnerIsFirst ? conflict.indexA : conflict.indexB) +
            (winner.routeIndex || 0),
        };
        if (shouldYield(loser, winner, loserConflict))
          startYield(loser, winner, loserConflict);
      }
    }

    for (const robot of state.robots) {
      if (robot.traffic) updateYield(robot);
    }
  }

  function winnerCleared(robot) {
    const traffic = robot.traffic;
    const winner = state.robots.find((other) => other.id === traffic.winnerId);
    if (!winner) return state.tick >= traffic.releaseTick;
    if (state.tick < traffic.releaseTick) return false;
    if (
      ["paused", "blocked"].includes(winner.status) &&
      state.tick - traffic.sinceTick > 12
    )
      return true;
    return (
      winner.routeIndex > traffic.winnerRouteIndex ||
      (!winner.missionId && !winner.traffic && winner.status === "idle")
    );
  }

  function resumeAfterYield(robot) {
    const traffic = robot.traffic;
    const savedRoute = traffic.resumeRoute || [];
    const rejoinIndex = Math.min(
      Math.max(0, traffic.rejoinIndex),
      savedRoute.length - 1,
    );
    const rejoin = savedRoute[rejoinIndex];
    const mission = activeMission(robot);
    const target = mission ? missionTarget(mission, robot.phase) : null;
    const blockers = [
      ...state.obstacles,
      ...state.robots
        .filter(
          (other) =>
            other.id !== robot.id &&
            ["idle", "charging", "waiting"].includes(other.status) &&
            other.phase !== "parking",
        )
        .map((other) => ({
          x: other.x,
          y: other.y,
          radius: ROBOT_RADIUS,
          kind: "robot",
        })),
    ];
    const connector = rejoin ? findPath(robot, rejoin, blockers) : [];
    const route = connector.length
      ? [...connector, ...savedRoute.slice(rejoinIndex + 1)]
      : target
        ? findPath(robot, target, blockers)
        : [];
    if (!route.length && target) {
      robot.status = "blocked";
      return false;
    }
    robot.route = route;
    robot.routeIndex = 0;
    robot.traffic = null;
    robot.status = "enroute";
    addEvent(
      state,
      `${robot.name} cleared the passing bay and rejoined its planned route.`,
      "success",
      { robotId: robot.id },
    );
    return true;
  }

  function updateYield(robot) {
    const traffic = robot.traffic;
    if (traffic.mode === "to-bay" && robot.routeIndex >= robot.route.length) {
      traffic.mode = "waiting";
      robot.status = "waiting";
      robot.route = [];
      robot.routeIndex = 0;
      addEvent(
        state,
        `${robot.name} waiting in ${WAREHOUSE.holdingBays.find((bay) => bay.id === traffic.bayId)?.name || "passing bay"}.`,
        "info",
        {
          robotId: robot.id,
        },
      );
    }
    if (traffic.mode === "waiting" && winnerCleared(robot)) {
      resumeAfterYield(robot);
      return;
    }
    if (traffic.mode === "waiting" && state.tick - traffic.sinceTick > 18) {
      state.metrics.deadlockRecoveries += 1;
      const winner =
        state.robots.find((other) => other.id === traffic.winnerId) || robot;
      const conflict = {
        ...traffic.conflictPoint,
        indexA: 0,
        winnerRouteIndex: traffic.winnerRouteIndex,
      };
      addEvent(
        state,
        `Deadlock recovery: ${robot.name} reassessing the blocked corridor.`,
        "warning",
        {
          robotId: robot.id,
        },
      );
      startYield(robot, winner, conflict, true);
    }
  }

  function currentBlockers(robot) {
    return [
      ...state.obstacles,
      ...state.robots
        .filter(
          (other) =>
            other.id !== robot.id &&
            ["idle", "charging", "waiting"].includes(other.status),
        )
        .map((other) => ({
          x: other.x,
          y: other.y,
          radius: ROBOT_RADIUS,
          kind: "robot",
        })),
    ];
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
            ((point.x - start.x) * dx + (point.y - start.y) * dy) /
              lengthSquared,
          ),
        )
      : 0;
    return Math.hypot(
      point.x - (start.x + ratio * dx),
      point.y - (start.y + ratio * dy),
    );
  }

  function moveAlongRoute(robot, target) {
    const waypoint = robot.route[robot.routeIndex];
    if (!waypoint) return true;
    const blockers = currentBlockers(robot);
    const blocker = blockers.find(
      (obstacle) =>
        pointSegmentDistance(obstacle, robot, waypoint) <
        obstacle.radius + ROBOT_RADIUS,
    );
    if (blocker) {
      const alternative = findPath(robot, target, blockers);
      if (alternative.length) {
        robot.route = alternative;
        robot.routeIndex = 0;
        robot.status = "avoiding";
        robot.replanCount += 1;
        state.metrics.totalReplans += 1;
        const blockerName =
          blocker.kind === "robot"
            ? "a stationary AMR"
            : blocker.label || "an obstacle";
        addEvent(
          state,
          `${robot.name} found a clear route around ${blockerName}.`,
          "warning",
          {
            robotId: robot.id,
            blockerId: blocker.id,
          },
        );
      } else {
        robot.status = "blocked";
        robot.blockedTicks = (robot.blockedTicks || 0) + 1;
        if (robot.blockedTicks === 8) {
          state.metrics.deadlockRecoveries += 1;
          addEvent(
            state,
            `${robot.name} blocked; deadlock recovery is searching for a clear route.`,
            "warning",
            {
              robotId: robot.id,
            },
          );
        }
        return false;
      }
    }

    const next = robot.route[robot.routeIndex];
    if (!next) return true;
    const dx = next.x - robot.x;
    const dy = next.y - robot.y;
    const distance = Math.hypot(dx, dy);
    const step = Math.min(robot.speed, distance);
    if (distance <= step) {
      robot.x = next.x;
      robot.y = next.y;
      robot.routeIndex += 1;
    } else {
      robot.x += (dx / distance) * step;
      robot.y += (dy / distance) * step;
    }
    if (distance) robot.heading = Math.atan2(dy, dx);
    robot.battery = Math.max(0, robot.battery - step * BATTERY_PER_METER);
    robot.blockedTicks = 0;
    return robot.routeIndex >= robot.route.length;
  }

  function releaseMissionReservations(mission) {
    if (mission.reservationsReleased) return;
    const source = state.inventory.find(
      (slot) => slot.slotId === mission.origin,
    );
    const destination = state.inventory.find(
      (slot) => slot.slotId === mission.destination,
    );
    if (source && !mission.pickedUp)
      source.reserved = Math.max(0, source.reserved - mission.quantity);
    if (destination)
      destination.reservedSpace = Math.max(
        0,
        destination.reservedSpace - mission.quantity,
      );
    mission.reservationsReleased = true;
  }

  function finishPickup(robot, mission) {
    if (mission.pickedUp) return;
    const source = state.inventory.find(
      (slot) => slot.slotId === mission.origin,
    );
    if (source) {
      source.reserved = Math.max(0, source.reserved - mission.quantity);
      source.quantity = Math.max(0, source.quantity - mission.quantity);
    }
    mission.pickedUp = true;
    robot.cargo = {
      sku: mission.sku,
      name: mission.itemName,
      quantity: mission.quantity,
    };
    robot.status = "loading";
    addEvent(
      state,
      `${robot.name} picked up ${mission.quantity} × ${mission.itemName} at ${mission.originName}.`,
      "success",
      {
        robotId: robot.id,
        missionId: mission.id,
      },
    );
  }

  function finishMission(robot, mission) {
    const destination = state.inventory.find(
      (slot) => slot.slotId === mission.destination,
    );
    if (destination) {
      if (!destination.quantity) destination.sku = mission.sku;
      destination.quantity += mission.quantity;
      destination.reservedSpace = Math.max(
        0,
        destination.reservedSpace - mission.quantity,
      );
    }
    mission.status = "completed";
    mission.completedAt = new Date().toISOString();
    mission.reservationsReleased = true;
    state.metrics.completedToday += 1;
    robot.cargo = null;
    robot.missionId = null;
    robot.traffic = null;
    robot.route = [];
    robot.routeIndex = 0;
    addEvent(
      state,
      `${robot.name} delivered ${mission.quantity} × ${mission.itemName} to ${mission.destinationName}.`,
      "success",
      {
        robotId: robot.id,
        missionId: mission.id,
      },
    );
    if (robot.battery < 22) {
      sendToCharger(robot);
    } else {
      sendToParking(robot);
    }
  }

  function startMissionStage(robot, mission) {
    if (robot.phase === "pickup") {
      finishPickup(robot, mission);
      mission.status = "in-progress";
      robot.phase = "delivery";
      const destination = locationById(mission.destination);
      robot.route = findPath(robot, destination, currentBlockers(robot));
      robot.routeIndex = 0;
      robot.status = "enroute";
      addEvent(
        state,
        `${robot.name} loaded ${mission.itemName}; routing to ${mission.destinationName}.`,
        "info",
        {
          robotId: robot.id,
          missionId: mission.id,
        },
      );
      return;
    }
    finishMission(robot, mission);
  }

  function freeBayForRobot(robot, bays) {
    const claimed = new Set(
      state.robots
        .filter((other) => other.id !== robot.id)
        .flatMap((other) => [
          other.parkingBayId,
          other.phase === "parking" ? other.returnTarget : null,
        ])
        .filter(Boolean),
    );
    return (
      bays
        .filter((bay) => !claimed.has(bay.id))
        .filter(
          (bay) =>
            !state.robots.some(
              (other) =>
                other.id !== robot.id &&
                Math.hypot(other.x - bay.x, other.y - bay.y) < 48,
            ),
        )
        .map((bay) => ({
          bay,
          distance: Math.hypot(bay.x - robot.x, bay.y - robot.y),
        }))
        .sort(
          (a, b) => a.distance - b.distance || a.bay.id.localeCompare(b.bay.id),
        )[0]?.bay || null
    );
  }

  function sendToParking(robot) {
    const bay = freeBayForRobot(robot, WAREHOUSE.parkingBays);
    if (!bay) {
      robot.phase = "parking";
      robot.status = "waiting";
      robot.parkingBayId = null;
      robot.returnTarget = null;
      robot.route = [];
      robot.routeIndex = 0;
      return;
    }
    if (Math.hypot(robot.x - bay.x, robot.y - bay.y) < 1) {
      robot.status = "idle";
      robot.phase = null;
      robot.parkingBayId = bay.id;
      robot.returnTarget = null;
      robot.route = [];
      robot.routeIndex = 0;
      return;
    }
    robot.returnTarget = bay.id;
    robot.phase = "parking";
    robot.parkingBayId = null;
    robot.route = findPath(robot, bay, currentBlockers(robot));
    robot.routeIndex = 0;
    robot.status = robot.route.length ? "parking" : "waiting";
    if (!robot.route.length) robot.returnTarget = null;
  }

  function chargerOwner(station) {
    return state.robots.find(
      (robot) =>
        robot.chargingStationId === station.id ||
        (robot.phase === "charge" && robot.returnTarget === station.id),
    );
  }

  function assignCharger(robot, station) {
    robot.phase = "charge";
    robot.returnTarget = station.id;
    robot.chargeQueueBayId = null;
    robot.parkingBayId = null;
    robot.route = findPath(robot, station, currentBlockers(robot));
    robot.routeIndex = 0;
    robot.status = robot.route.length ? "enroute" : "blocked";
  }

  function queueForCharger(robot) {
    robot.phase = "charge";
    robot.returnTarget = null;
    robot.chargingStationId = null;
    robot.parkingBayId = null;
    if (robot.chargeQueueBayId) return;

    const availableBays = WAREHOUSE.holdingBays.filter(
      (bay) =>
        !state.robots.some(
          (other) =>
            other.id !== robot.id &&
            (other.chargeQueueBayId === bay.id ||
              other.traffic?.bayId === bay.id),
        ),
    );
    const queueBay = freeBayForRobot(robot, availableBays);
    if (!queueBay) {
      robot.status = "waiting";
      robot.route = [];
      robot.routeIndex = 0;
      return;
    }

    robot.chargeQueueBayId = queueBay.id;
    robot.route = findPath(robot, queueBay, [
      ...state.obstacles,
      ...state.robots
        .filter(
          (other) =>
            other.id !== robot.id &&
            ["idle", "charging", "waiting"].includes(other.status),
        )
        .map((other) => ({
          x: other.x,
          y: other.y,
          radius: ROBOT_RADIUS,
          kind: "robot",
        })),
    ]);
    robot.routeIndex = 0;
    robot.status = robot.route.length ? "parking" : "waiting";
  }

  function requestCharger(robot) {
    const stations = WAREHOUSE.stations
      .filter(
        (station) => station.kind === "charging" && !chargerOwner(station),
      )
      .map((station) => ({
        station,
        route: findPath(robot, station, currentBlockers(robot)),
      }))
      .filter((candidate) => candidate.route.length)
      .sort(
        (a, b) =>
          pathDistance(robot, a.route) - pathDistance(robot, b.route) ||
          a.station.id.localeCompare(b.station.id),
      );
    if (!stations.length) {
      queueForCharger(robot);
      return false;
    }
    assignCharger(robot, stations[0].station);
    return true;
  }

  function deliveryChargeTarget(robot, mission) {
    const destination = locationById(mission.destination);
    if (!destination) return CHARGED_BATTERY;
    const deliveryRoute = findPath(robot, destination, currentBlockers(robot));
    if (!deliveryRoute.length) return CHARGED_BATTERY;
    const deliveryDistance = pathDistance(robot, deliveryRoute);
    const chargerDistances = WAREHOUSE.stations
      .filter((station) => station.kind === "charging")
      .map((station) => {
        const route = findPath(destination, station, state.obstacles);
        return route.length ? pathDistance(destination, route) : Infinity;
      });
    const chargeDistance = Math.min(...chargerDistances);
    return Math.max(
      robot.battery,
      Math.min(
        98,
        Math.ceil((deliveryDistance + chargeDistance) * BATTERY_PER_METER + 28),
      ),
    );
  }

  function releaseChargingRobot(robot, message) {
    const mission = activeMission(robot);
    robot.chargingStationId = null;
    robot.chargeTargetBattery = null;
    robot.chargeQueueBayId = null;
    robot.returnTarget = null;
    if (mission && robot.chargeResumePhase === "delivery") {
      const destination = locationById(mission.destination);
      robot.phase = "delivery";
      robot.route = findPath(robot, destination, currentBlockers(robot));
      robot.routeIndex = 0;
      robot.status = robot.route.length ? "enroute" : "blocked";
      delete robot.chargeResumePhase;
      addEvent(
        state,
        `${robot.name} recharged and resumed ${mission.id}.`,
        "success",
        { robotId: robot.id },
      );
      return;
    }
    robot.status = "idle";
    robot.phase = null;
    if (message) addEvent(state, message, "success", { robotId: robot.id });
  }

  function sendToCharger(robot) {
    if (
      robot.status === "charging" ||
      (robot.phase === "charge" && robot.returnTarget)
    )
      return;
    const mission = activeMission(robot);
    if (mission && !mission.pickedUp) {
      releaseMissionReservations(mission);
      mission.status = "queued";
      mission.robotId = null;
      robot.missionId = null;
      robot.cargo = null;
    } else if (mission) {
      mission.status = "in-progress";
      robot.chargeResumePhase = "delivery";
      robot.chargeTargetBattery = deliveryChargeTarget(robot, mission);
    }
    robot.traffic = null;
    robot.phase = "charge";
    robot.parkingBayId = null;
    robot.chargeTargetBattery ||= CHARGED_BATTERY;
    requestCharger(robot);
    addEvent(
      state,
      `${robot.name} has been routed to the nearest available charge station.`,
      "warning",
      { robotId: robot.id },
    );
  }

  function updateChargerQueue() {
    const waiting = state.robots
      .filter(
        (robot) =>
          robot.phase === "charge" &&
          !robot.returnTarget &&
          robot.status !== "charging",
      )
      .sort((a, b) => a.battery - b.battery || a.id.localeCompare(b.id));
    const queuedMission = state.missions
      .filter((mission) => mission.status === "queued")
      .sort(
        (a, b) =>
          b.priority - a.priority || a.createdAt.localeCompare(b.createdAt),
      )[0];

    if (queuedMission && waiting.length && waiting[0].battery <= 22) {
      const chargingRobots = state.robots.filter(
        (robot) => robot.status === "charging" && !activeMission(robot),
      );
      const releasable = chargingRobots.find(
        (robot) =>
          robot.battery >= waiting[0].battery + 12 &&
          canSafelyRunMission(state, robot, queuedMission),
      );
      if (releasable) {
        releaseChargingRobot(
          releasable,
          `${releasable.name} released its charger for a critically low-battery AMR.`,
        );
      }
    }

    for (const robot of waiting) {
      requestCharger(robot);
    }
  }

  function parkUnassignedIdleRobots() {
    for (const robot of state.robots) {
      if (
        robot.status === "idle" &&
        !robot.missionId &&
        !robot.parkingBayId &&
        !robot.phase
      ) {
        sendToParking(robot);
      }
    }
  }

  function chargeForQueuedMission() {
    const queued = state.missions
      .filter((mission) => mission.status === "queued")
      .sort(
        (a, b) =>
          b.priority - a.priority || a.createdAt.localeCompare(b.createdAt),
      );
    if (
      !queued.length ||
      state.robots.some(
        (robot) => robot.phase === "charge" || robot.status === "charging",
      )
    ) {
      return false;
    }
    for (const mission of queued) {
      const candidates = state.robots
        .filter(
          (robot) => robot.status === "idle" && robot.battery > BATTERY_RESERVE,
        )
        .map((robot) => ({ robot, plan: missionPlan(state, robot, mission) }))
        .filter((candidate) => candidate.plan)
        .sort(
          (a, b) =>
            b.robot.battery - a.robot.battery ||
            a.plan.pickupDistance - b.plan.pickupDistance ||
            a.robot.id.localeCompare(b.robot.id),
        );
      if (
        !candidates.length ||
        candidates.some(
          ({ robot, plan }) => robot.battery >= plan.requiredBattery + 8,
        )
      ) {
        continue;
      }

      const { robot, plan } = candidates[0];
      const neededBattery = Math.min(CHARGED_BATTERY, plan.requiredBattery + 8);
      if (robot.battery < neededBattery) {
        addEvent(
          state,
          `${robot.name} is charging before dispatching queued ${mission.id}.`,
          "warning",
          { robotId: robot.id, missionId: mission.id },
        );
        sendToCharger(robot);
        return true;
      }
    }
    return false;
  }

  function stepRobot(robot) {
    if (robot.status === "paused") return;
    if (robot.status === "loading") {
      robot.status = "enroute";
      return;
    }
    if (robot.status === "charging") {
      robot.battery = Math.min(100, robot.battery + CHARGING_RATE);
      if (robot.battery >= (robot.chargeTargetBattery || CHARGED_BATTERY)) {
        releaseChargingRobot(
          robot,
          `${robot.name} finished charging and is available.`,
        );
      }
      return;
    }

    if (robot.traffic) {
      if (robot.traffic.mode === "waiting") return;
      if (robot.traffic.mode === "to-bay") {
        const bay = WAREHOUSE.holdingBays.find(
          (item) => item.id === robot.traffic.bayId,
        );
        if (moveAlongRoute(robot, bay)) updateYield(robot);
        return;
      }
    }

    if (robot.phase === "charge") {
      if (!robot.returnTarget) {
        if (robot.chargeQueueBayId) {
          const bay = WAREHOUSE.holdingBays.find(
            (item) => item.id === robot.chargeQueueBayId,
          );
          if (bay && robot.route.length && moveAlongRoute(robot, bay)) {
            robot.status = "waiting";
            robot.route = [];
            robot.routeIndex = 0;
          }
        }
        return;
      }
      const charging = WAREHOUSE.stations.find(
        (station) => station.id === robot.returnTarget,
      );
      if (!charging) {
        robot.returnTarget = null;
        requestCharger(robot);
        return;
      }
      replanAheadOfObstacle(robot, charging);
      if (moveAlongRoute(robot, charging)) {
        const otherOccupant = state.robots.find(
          (other) =>
            other.id !== robot.id && other.chargingStationId === charging.id,
        );
        if (otherOccupant) {
          robot.returnTarget = null;
          robot.status = "waiting";
          requestCharger(robot);
          return;
        }
        robot.chargingStationId = charging.id;
        robot.status = "charging";
        robot.phase = null;
        robot.returnTarget = null;
        addEvent(
          state,
          `${robot.name} docked at ${charging.name} and started charging.`,
          "info",
          { robotId: robot.id },
        );
      }
      return;
    }

    if (robot.phase === "parking") {
      const bay = WAREHOUSE.parkingBays.find(
        (item) => item.id === robot.returnTarget,
      );
      if (!bay) {
        sendToParking(robot);
        return;
      }
      replanAheadOfObstacle(robot, bay);
      if (moveAlongRoute(robot, bay)) {
        robot.status = "idle";
        robot.phase = null;
        robot.parkingBayId = bay.id;
        robot.returnTarget = null;
        robot.traffic = null;
        addEvent(
          state,
          `${robot.name} parked at available bay ${bay.name}.`,
          "info",
          { robotId: robot.id },
        );
      }
      return;
    }

    const mission = activeMission(robot);
    if (!mission) {
      robot.missionId = null;
      robot.status = "idle";
      if (robot.battery < 20) sendToCharger(robot);
      return;
    }
    if (robot.phase === "pickup" && !mission.pickedUp) {
      const plan = missionPlan(state, robot, mission);
      if (!plan || robot.battery < plan.requiredBattery + 8) {
        sendToCharger(robot);
        return;
      }
    } else if (
      robot.phase === "delivery" &&
      mission.pickedUp &&
      robot.battery < deliveryChargeTarget(robot, mission) - 8
    ) {
      sendToCharger(robot);
      return;
    }
    const target = missionTarget(mission, robot.phase);
    if (!target) {
      robot.status = "blocked";
      return;
    }

    replanAheadOfObstacle(robot, target);
    if (moveAlongRoute(robot, target)) startMissionStage(robot, mission);
  }

  function tick() {
    if (!state.running) return;
    state.tick += 1;
    for (const obstacle of state.obstacles) {
      obstacle.x += obstacle.vx;
      if (obstacle.x < OBSTACLE_MIN_X || obstacle.x > OBSTACLE_MAX_X)
        obstacle.vx *= -1;
    }
    updateRouteReservations();
    coordinateTraffic();
    for (const robot of state.robots) stepRobot(robot);
    updateChargerQueue();
    dispatchQueued(state);
    chargeForQueuedMission();
    parkUnassignedIdleRobots();
    updateSensors();
    if (state.tick % 15 === 0) persist(state);
    publish();
  }

  function start() {
    if (interval) return;
    state.running = true;
    updateSensors();
    interval = setInterval(tick, 1000);
    interval.unref();
    publish();
  }

  function stop() {
    if (interval) clearInterval(interval);
    interval = null;
    state.running = false;
    persist(state);
    publish();
  }

  function toggle() {
    state.running = !state.running;
    if (state.running) start();
    else {
      if (interval) clearInterval(interval);
      interval = null;
      addEvent(state, "Simulation paused by operator.", "warning");
      persist(state);
      publish();
    }
    return snapshot();
  }

  function controlRobot(id, action) {
    const robot = state.robots.find((item) => item.id === id);
    if (!robot) throw new Error("Robot not found.");
    if (action === "pause" && robot.missionId) {
      robot.status = "paused";
      addEvent(state, `${robot.name} paused by operator.`, "warning", {
        robotId: robot.id,
      });
    } else if (action === "resume" && robot.status === "paused") {
      robot.status = robot.traffic ? "yielding" : "enroute";
      addEvent(state, `${robot.name} resumed its mission.`, "info", {
        robotId: robot.id,
      });
    } else if (action === "return-to-charge") {
      sendToCharger(robot);
    } else if (action === "return-to-parking" && !robot.missionId) {
      robot.traffic = null;
      robot.chargeQueueBayId = null;
      robot.chargingStationId = null;
      robot.chargeTargetBattery = null;
      robot.chargeResumePhase = null;
      robot.returnTarget = null;
      robot.phase = null;
      robot.status = "idle";
      robot.route = [];
      robot.routeIndex = 0;
      sendToParking(robot);
    } else {
      throw new Error("Unsupported robot action.");
    }
    persist(state);
    publish();
    return snapshot();
  }

  function addObstacle(kind) {
    if (kind !== "person" && kind !== "vehicle")
      throw new Error("Obstacle type must be person or vehicle.");
    const number = state.nextObstacleNumber++;
    state.obstacles.push({
      id: `${kind}-${number}`,
      label:
        kind === "person"
          ? `Worker ${String(number).padStart(2, "0")}`
          : `Forklift ${String(number).padStart(2, "0")}`,
      x: 340 + (number % 5) * 55,
      y: kind === "person" ? 300 : 350,
      vx: kind === "person" ? 1 : -0.8,
      vy: 0,
      radius: kind === "person" ? 25 : 34,
      kind,
      confidence: kind === "person" ? 0.94 : 0.98,
    });
    addEvent(
      state,
      `Scenario: moving ${kind} added to the shared warehouse map.`,
      "warning",
    );
    persist(state);
    publish();
    return snapshot();
  }

  function reset() {
    if (interval) clearInterval(interval);
    interval = null;
    const fresh = createInitialState();
    Object.keys(state).forEach((key) => delete state[key]);
    Object.assign(state, fresh);
    persist(state);
    start();
    return snapshot();
  }

  return {
    addObstacle,
    controlRobot,
    emitter,
    getState: snapshot,
    reset,
    start,
    stop,
    tick,
    toggle,
  };
}

module.exports = { createSimulation };
