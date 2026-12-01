const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const SVG_NS = "http://www.w3.org/2000/svg";
const API_BASE_URL = (window.AMR_API_BASE_URL || "").replace(/\/+$/, "");
const ROBOT_COLORS = ["#8adca6", "#90c1f1", "#e7bd77", "#c5a5ee"];
const MISSION_RULES = {
  putaway: {
    origin: ["dock"],
    originIds: ["inbound"],
    destination: ["storage"],
  },
  replenish: {
    origin: ["storage"],
    destination: ["station"],
    destinationIds: ["assembly", "packing"],
  },
  dispatch: {
    origin: ["storage"],
    destination: ["dock"],
    destinationIds: ["outbound"],
  },
  transfer: { origin: ["storage"], destination: ["storage"] },
};

let state = null;
let currentPage = "overview";
let selectedRobotId = null;
let sceneReady = false;
let sceneZoom = 1;
let sceneAngle = 0;
let scenePanX = 0;
let scenePanY = 0;
let sceneViewMode = "3d";
let dragState = null;
let toastTimer = null;

async function api(url, options = {}) {
  const response = await fetch(`${API_BASE_URL}${url}`, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(result.error || "The request could not be completed.");
  return result;
}

function svg(name, attributes = {}, text = "") {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes))
    node.setAttribute(key, value);
  if (text) node.textContent = text;
  return node;
}

function project(x, y, z = 0) {
  if (sceneViewMode === "2d")
    return { x: 120 + x + scenePanX, y: 25 + y + scenePanY };
  const cx = x - 500;
  const cy = y - 320;
  const cosine = Math.cos(sceneAngle);
  const sine = Math.sin(sceneAngle);
  const rotatedX = cx * cosine - cy * sine;
  const rotatedY = cx * sine + cy * cosine;
  return {
    x: 620 + (rotatedX - rotatedY) * 0.68 + scenePanX,
    y: 330 + (rotatedX + rotatedY) * 0.35 - z * 0.72 + scenePanY,
  };
}

function pointsString(points) {
  return points.map((point) => `${point.x},${point.y}`).join(" ");
}

function drawPolygon(
  parent,
  points,
  fill,
  stroke = "none",
  strokeWidth = 1,
  extra = {},
) {
  const polygon = svg("polygon", {
    points: pointsString(points),
    fill,
    stroke,
    "stroke-width": strokeWidth,
    ...extra,
  });
  parent.append(polygon);
  return polygon;
}

function drawLine(parent, a, b, color, width = 1, extra = {}) {
  parent.append(
    svg("line", {
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      stroke: color,
      "stroke-width": width,
      ...extra,
    }),
  );
}

function drawText(parent, x, y, text, fill = "#bbc9c0", size = 10, extra = {}) {
  parent.append(
    svg(
      "text",
      {
        x,
        y,
        fill,
        "font-size": size,
        "font-family": "Segoe UI, sans-serif",
        "text-anchor": "middle",
        ...extra,
      },
      text,
    ),
  );
}

function drawCuboid(
  parent,
  x,
  y,
  z,
  width,
  depth,
  height,
  palette,
  extra = {},
) {
  const base = [
    project(x, y, z),
    project(x + width, y, z),
    project(x + width, y + depth, z),
    project(x, y + depth, z),
  ];
  const top = [
    project(x, y, z + height),
    project(x + width, y, z + height),
    project(x + width, y + depth, z + height),
    project(x, y + depth, z + height),
  ];
  drawPolygon(
    parent,
    [base[0], base[1], top[1], top[0]],
    palette.front,
    palette.edge,
    0.8,
    extra,
  );
  drawPolygon(
    parent,
    [base[1], base[2], top[2], top[1]],
    palette.side,
    palette.edge,
    0.8,
    extra,
  );
  drawPolygon(parent, top, palette.top, palette.edge, 0.8, extra);
  return { base, top };
}

function initializeOverviewMap() {
  const group = $("#overview-static");
  group.replaceChildren();
  for (const rack of state.warehouse.obstacles) {
    group.append(
      svg("rect", {
        x: rack.x,
        y: rack.y,
        width: rack.width,
        height: rack.height,
        rx: 5,
        fill: "#26312d",
        stroke: "#405149",
        "stroke-width": 2,
      }),
      svg(
        "text",
        {
          x: rack.x + rack.width / 2,
          y: rack.y + rack.height / 2,
          fill: "#a7b3ac",
          "font-size": 13,
          "text-anchor": "middle",
          "dominant-baseline": "middle",
        },
        rack.label,
      ),
    );
  }
  for (const station of state.warehouse.stations) {
    group.append(
      svg("rect", {
        x: station.x - 24,
        y: station.y - 17,
        width: 48,
        height: 34,
        rx: 7,
        fill: station.kind === "charging" ? "#302742" : "#1d3328",
        stroke: "#607e68",
        "stroke-width": 1.5,
      }),
      svg(
        "text",
        {
          x: station.x,
          y: station.y + 32,
          fill: "#ccd7d0",
          "font-size": 10,
          "text-anchor": "middle",
        },
        station.shortName,
      ),
    );
  }
  for (const bay of state.warehouse.holdingBays) {
    group.append(
      svg("rect", {
        x: bay.x - 16,
        y: bay.y - 16,
        width: 32,
        height: 32,
        rx: 6,
        fill: "#1c2a24",
        stroke: "#698a70",
        "stroke-dasharray": "3 3",
      }),
    );
  }
}

function initializeScene() {
  const floor = $("#scene-floor");
  const lanes = $("#scene-lanes");
  const racks = $("#scene-racks");
  const stations = $("#scene-stations");
  floor.replaceChildren();
  lanes.replaceChildren();
  racks.replaceChildren();
  stations.replaceChildren();

  const corners = [
    project(0, 0),
    project(1000, 0),
    project(1000, 640),
    project(0, 640),
  ];
  drawPolygon(floor, corners, "url(#floor-gradient)", "#42534a", 3);

  for (let x = 0; x <= 1000; x += 80) {
    drawLine(floor, project(x, 0), project(x, 640), "#ffffff0b", 1);
  }
  for (let y = 0; y <= 640; y += 80) {
    drawLine(floor, project(0, y), project(1000, y), "#ffffff0b", 1);
  }

  for (const segment of state.warehouse.laneSegments) {
    lanes.append(
      svg("polyline", {
        points: pointsString([
          project(segment.x1, segment.y1, 1),
          project(segment.x2, segment.y2, 1),
        ]),
        fill: "none",
        stroke: "#dfc34c",
        "stroke-width": 3,
        "stroke-opacity": 0.6,
        "stroke-dasharray": "15 9",
        "stroke-linecap": "round",
      }),
    );
  }
  state.warehouse.holdingBays.forEach((bay) => {
    const p = project(bay.x, bay.y, 1);
    drawPolygon(
      lanes,
      [
        project(bay.x - 22, bay.y - 18, 1),
        project(bay.x + 22, bay.y - 18, 1),
        project(bay.x + 22, bay.y + 18, 1),
        project(bay.x - 22, bay.y + 18, 1),
      ],
      "#5fa87915",
      "#74c38e88",
      1.3,
      { "stroke-dasharray": "4 3" },
    );
    drawText(lanes, p.x, p.y + 3, "YIELD", "#8bcda0", 5, {
      "letter-spacing": 1,
    });
  });

  for (const rack of [...state.warehouse.racks].sort(
    (a, b) => a.x + a.y - (b.x + b.y),
  )) {
    const rackGroup = svg("g", { filter: "url(#scene-shadow)" });
    if (sceneViewMode === "2d") {
      const topLeft = project(rack.x, rack.y);
      rackGroup.append(
        svg("rect", {
          x: topLeft.x,
          y: topLeft.y,
          width: rack.width,
          height: rack.depth,
          rx: 5,
          fill: "#574936",
          stroke: "#d0ad76",
          "stroke-width": 2,
        }),
      );
      for (let column = 1; column < 4; column++) {
        const x = topLeft.x + (column * rack.width) / 4;
        drawLine(
          rackGroup,
          { x, y: topLeft.y + 5 },
          { x, y: topLeft.y + rack.depth - 5 },
          "#c3a979",
          1,
        );
      }
      for (let row = 1; row < 4; row++) {
        const y = topLeft.y + (row * rack.depth) / 4;
        drawLine(
          rackGroup,
          { x: topLeft.x + 5, y },
          { x: topLeft.x + rack.width - 5, y },
          "#c3a979",
          1,
        );
      }
      drawText(
        rackGroup,
        topLeft.x + rack.width / 2,
        topLeft.y + rack.depth / 2,
        rack.label,
        "#f1d4a9",
        13,
        { "font-weight": 700, "letter-spacing": 1.5 },
      );
      racks.append(rackGroup);
      continue;
    }
    drawCuboid(rackGroup, rack.x, rack.y, 0, rack.width, rack.depth, 6, {
      front: "#554a3b",
      side: "#40372e",
      top: "#8f7350",
      edge: "#c5a26c",
    });
    for (let column = 0; column <= 3; column++) {
      const x = rack.x + column * (rack.width / 3);
      drawLine(
        rackGroup,
        project(x, rack.y, 6),
        project(x, rack.y, rack.height),
        "#90a39a",
        3,
      );
      drawLine(
        rackGroup,
        project(x, rack.y + rack.depth, 6),
        project(x, rack.y + rack.depth, rack.height),
        "#73867d",
        3,
      );
    }
    for (let level = 1; level <= 3; level++) {
      const z = level * 27;
      drawLine(
        rackGroup,
        project(rack.x, rack.y, z),
        project(rack.x + rack.width, rack.y, z),
        "#b0bdb4",
        2,
      );
      drawLine(
        rackGroup,
        project(rack.x, rack.y + rack.depth, z),
        project(rack.x + rack.width, rack.y + rack.depth, z),
        "#82968c",
        2,
      );
      for (let row = 0; row < 2; row++) {
        for (let column = 0; column < 3; column++) {
          const boxX = rack.x + 5 + column * 44;
          const boxY = rack.y + 5 + row * 73;
          const tint = (column + row + level) % 3;
          const palettes = [
            {
              front: "#b7834e",
              side: "#885e39",
              top: "#e2b675",
              edge: "#755330",
            },
            {
              front: "#bd8b52",
              side: "#8a603a",
              top: "#eac180",
              edge: "#755330",
            },
            {
              front: "#a97846",
              side: "#805735",
              top: "#dcae70",
              edge: "#755330",
            },
          ];
          drawCuboid(rackGroup, boxX, boxY, z + 2, 39, 31, 22, palettes[tint]);
          const label = project(boxX + 20, boxY + 28, z + 12);
          drawLine(
            rackGroup,
            { x: label.x - 5, y: label.y },
            { x: label.x + 4, y: label.y },
            "#f0d7aeaa",
            0.9,
          );
        }
      }
    }
    const label = project(
      rack.x + rack.width / 2,
      rack.y + rack.depth / 2,
      rack.height + 5,
    );
    drawText(rackGroup, label.x, label.y - 5, rack.label, "#f1d4a9", 10, {
      "font-weight": 700,
      "letter-spacing": 1.5,
    });
    racks.append(rackGroup);
  }

  renderSceneLocations();
  sceneReady = true;
}

function renderSceneLocations() {
  const layer = $("#scene-stations");
  layer.replaceChildren();
  for (const station of state.warehouse.stations) {
    const color = station.kind === "charging" ? "#b99ae9" : "#85d8a0";
    const point = project(station.x, station.y, 2);
    const occupant = state.robots.find(
      (robot) =>
        robot.chargingStationId === station.id ||
        (robot.phase === "charge" && robot.returnTarget === station.id),
    );
    if (sceneViewMode === "2d") {
      layer.append(
        svg("rect", {
          x: point.x - 21,
          y: point.y - 15,
          width: 42,
          height: 30,
          rx: 5,
          fill: station.kind === "charging" ? "#483661" : "#244330",
          stroke: color,
          "stroke-width": 1.5,
        }),
      );
    } else {
      drawCuboid(layer, station.x - 22, station.y - 18, 1, 44, 36, 7, {
        front: station.kind === "charging" ? "#483661" : "#244330",
        side: station.kind === "charging" ? "#332648" : "#1c3425",
        top: station.kind === "charging" ? "#725b96" : "#39704a",
        edge: color,
      });
    }
    drawText(
      layer,
      point.x,
      point.y + 3,
      station.kind === "charging" ? "ϟ" : "▣",
      "#d9eadc",
      13,
      { "font-weight": 700 },
    );
    drawText(
      layer,
      point.x,
      point.y + 23,
      station.name.toUpperCase(),
      "#d0ddd4",
      7,
      { "font-weight": 700, "letter-spacing": 0.7 },
    );
    if (station.kind === "charging") {
      drawText(
        layer,
        point.x,
        point.y + 34,
        occupant
          ? `${occupant.id} · ${Math.round(occupant.battery)}%`
          : "AVAILABLE",
        occupant ? "#d2bdf2" : "#a8c9b0",
        6,
        { "font-weight": 700 },
      );
    }
  }

  const inventory = new Map(state.inventory.map((slot) => [slot.slotId, slot]));
  for (const slot of state.warehouse.storageSlots) {
    const stock = inventory.get(slot.id);
    const p = project(slot.x, slot.y, 4);
    const fill = stock?.quantity ? "#e4b773" : "#789184";
    layer.append(
      svg("circle", {
        cx: p.x,
        cy: p.y,
        r: 10,
        fill: `${fill}22`,
        stroke: fill,
        "stroke-width": 1.5,
      }),
    );
    drawText(layer, p.x, p.y + 2, "▣", fill, 8, { "font-weight": 700 });
    if ($("#toggle-inventory")?.checked) {
      drawText(
        layer,
        p.x,
        p.y + 17,
        `${slot.id} · ${stock?.quantity || 0}`,
        "#d8d1b3",
        6,
        { "font-weight": 600 },
      );
    }
  }

  for (const bay of state.warehouse.parkingBays) {
    const p = project(bay.x, bay.y, 3);
    const occupant = state.robots.find(
      (robot) =>
        robot.parkingBayId === bay.id ||
        (robot.phase === "parking" && robot.returnTarget === bay.id),
    );
    layer.append(
      svg("ellipse", {
        cx: p.x,
        cy: p.y,
        rx: 17,
        ry: 8,
        fill: occupant ? "#83d9a822" : "#83d9a80b",
        stroke: occupant ? "#83d9a8aa" : "#83d9a855",
        "stroke-width": 1,
        "stroke-dasharray": occupant ? "none" : "3 3",
      }),
    );
    drawText(
      layer,
      p.x,
      p.y + 2,
      occupant ? occupant.id.replace("AMR-", "") : "P",
      occupant ? "#c4ebcf" : "#9bc5a5",
      6,
      { "font-weight": 700 },
    );
    drawText(
      layer,
      p.x,
      p.y + 14,
      occupant ? "PARKED" : "OPEN BAY",
      "#b1c2b7",
      5,
      { "font-weight": 600, "letter-spacing": 0.3 },
    );
  }
}

function renderSceneRoutes() {
  const layer = $("#scene-routes");
  layer.replaceChildren();
  state.robots.forEach((robot, index) => {
    const active =
      robot.missionId ||
      robot.phase === "charge" ||
      robot.phase === "parking" ||
      robot.traffic;
    if (!active || !robot.route?.length) return;
    const color = ROBOT_COLORS[index % ROBOT_COLORS.length];
    const points = [
      project(robot.x, robot.y, 3),
      ...robot.route
        .slice(robot.routeIndex || 0)
        .map((point) => project(point.x, point.y, 2)),
    ];
    layer.append(
      svg("polyline", {
        points: pointsString(points),
        fill: "none",
        stroke: robot.traffic ? "#efbb69" : color,
        "stroke-width": robot.traffic ? 4 : 3,
        "stroke-opacity": 0.78,
        "stroke-dasharray": robot.traffic ? "7 5" : "10 6",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    );
    if (robot.missionId) {
      const mission = state.missions.find(
        (item) => item.id === robot.missionId,
      );
      const target =
        mission &&
        state.warehouse.locations.find(
          (item) =>
            item.id ===
            (robot.phase === "pickup" ? mission.origin : mission.destination),
        );
      if (target) {
        const p = project(target.x, target.y, 2);
        layer.append(
          svg("circle", {
            cx: p.x,
            cy: p.y,
            r: 10,
            fill: "none",
            stroke: color,
            "stroke-width": 2,
            "stroke-dasharray": "3 3",
          }),
        );
      }
    }
  });
}

function renderSceneSensors() {
  const layer = $("#scene-sensors");
  layer.replaceChildren();
  const showLidar = $("#toggle-lidar")?.checked;
  const showCamera = $("#toggle-camera")?.checked;
  if (!showLidar && !showCamera) return;

  for (const robot of state.robots) {
    const sensors = robot.sensors;
    if (!sensors) continue;
    const lidarRange = showLidar ? sensors.lidar.range : 0;
    if (lidarRange) {
      const ring = Array.from({ length: 49 }, (_, index) => {
        const angle = (index / 48) * Math.PI * 2;
        return project(
          robot.x + Math.cos(angle) * lidarRange,
          robot.y + Math.sin(angle) * lidarRange,
          1,
        );
      });
      drawPolygon(layer, ring, "#64d7d20a", "#5ccbc355", 1, {
        "stroke-dasharray": "5 5",
      });
    }
    if (showCamera) {
      const fov = (sensors.camera.fovDegrees * Math.PI) / 180;
      const left = robot.heading - fov / 2;
      const right = robot.heading + fov / 2;
      const wedge = [
        project(robot.x, robot.y, 2),
        project(
          robot.x + Math.cos(left) * sensors.lidar.range * 0.78,
          robot.y + Math.sin(left) * sensors.lidar.range * 0.78,
          1,
        ),
        project(
          robot.x + Math.cos(robot.heading) * sensors.lidar.range * 0.78,
          robot.y + Math.sin(robot.heading) * sensors.lidar.range * 0.78,
          1,
        ),
        project(
          robot.x + Math.cos(right) * sensors.lidar.range * 0.78,
          robot.y + Math.sin(right) * sensors.lidar.range * 0.78,
          1,
        ),
      ];
      drawPolygon(layer, wedge, "#68a7f00b", "#78aef055", 1);
    }
    for (const track of sensors.tracks) {
      const start = project(robot.x, robot.y, 4);
      const end = project(track.x, track.y, 2);
      drawLine(
        layer,
        start,
        end,
        track.kind === "person" ? "#f2bd6d88" : "#ba9ce788",
        1,
        { "stroke-dasharray": "3 5" },
      );
      layer.append(
        svg("circle", {
          cx: end.x,
          cy: end.y,
          r: 3,
          fill: track.kind === "person" ? "#efbd70" : "#b99ae8",
        }),
      );
    }
  }
}

function renderSceneActors() {
  const obstacleLayer = $("#scene-obstacles");
  const robotLayer = $("#scene-robots");
  obstacleLayer.replaceChildren();

  for (const obstacle of state.obstacles) {
    const group = svg("g", { "data-obstacle-id": obstacle.id });
    const p = project(obstacle.x, obstacle.y, 1);
    if (obstacle.kind === "person") {
      const foot = project(obstacle.x, obstacle.y, 0);
      drawPolygon(
        group,
        [
          project(obstacle.x - 11, obstacle.y - 8, 0),
          project(obstacle.x + 11, obstacle.y - 8, 0),
          project(obstacle.x + 11, obstacle.y + 8, 0),
          project(obstacle.x - 11, obstacle.y + 8, 0),
        ],
        "#efb96b33",
        "#eabb75",
        1,
      );
      group.append(
        svg("ellipse", {
          cx: foot.x,
          cy: foot.y - 16,
          rx: 7,
          ry: 11,
          fill: "#e7b56f",
          stroke: "#fff0c8",
          "stroke-width": 1,
        }),
      );
      group.append(
        svg("circle", {
          cx: foot.x,
          cy: foot.y - 31,
          r: 5.2,
          fill: "#e8c69a",
          stroke: "#fff0d4",
          "stroke-width": 1,
        }),
      );
      drawText(group, p.x, p.y + 9, obstacle.label, "#e5cda9", 7, {
        "font-weight": 600,
      });
    } else {
      if (sceneViewMode === "2d") {
        group.append(
          svg("rect", {
            x: p.x - 18,
            y: p.y - 12,
            width: 36,
            height: 24,
            rx: 4,
            fill: "#504267",
            stroke: "#c6afea",
            "stroke-width": 1.5,
          }),
        );
        drawText(group, p.x, p.y + 4, "F", "#f0e9fa", 10, {
          "font-weight": 800,
        });
      } else {
        drawCuboid(
          group,
          obstacle.x - 20,
          obstacle.y - 13,
          1,
          40,
          26,
          19,
          {
            front: "#504267",
            side: "#342a46",
            top: "#8b77b0",
            edge: "#c6afea",
          },
          { filter: "url(#scene-shadow)" },
        );
        drawText(group, p.x + 3, p.y - 4, "F", "#f0e9fa", 10, {
          "font-weight": 800,
        });
      }
      drawText(group, p.x, p.y + 24, obstacle.label, "#c8b7e5", 7, {
        "font-weight": 600,
      });
    }
    obstacleLayer.append(group);
  }

  state.robots.forEach((robot, index) => {
    const color = ROBOT_COLORS[index % ROBOT_COLORS.length];
    const position = project(robot.x, robot.y, 2);
    let group = [...robotLayer.children].find(
      (item) => item.dataset.robotId === robot.id,
    );
    if (!group) {
      group = svg("g", { "data-robot-id": robot.id });
      robotLayer.append(group);
    }
    group.classList.add("scene-robot");
    group.setAttribute("tabindex", "0");
    group.setAttribute("role", "button");
    group.setAttribute("aria-label", `${robot.name}, ${robot.status}`);
    group.setAttribute(
      "transform",
      sceneViewMode === "2d"
        ? `translate(${project(robot.x, robot.y).x} ${project(robot.x, robot.y).y})`
        : "translate(0 0)",
    );
    group.setAttribute(
      "style",
      "cursor:pointer;transition:transform .65s linear",
    );
    group.replaceChildren();
    if (sceneViewMode === "2d") {
      group.append(
        svg("ellipse", {
          cx: 0,
          cy: 0,
          rx: 25,
          ry: 19,
          fill: `${color}20`,
          stroke: `${color}77`,
          "stroke-width": 1,
          "stroke-dasharray": "4 4",
        }),
      );
      const body = svg("g", {
        transform: `rotate(${(robot.heading * 180) / Math.PI})`,
      });
      body.append(
        svg("rect", {
          x: -18,
          y: -12,
          width: 36,
          height: 24,
          rx: 5,
          fill: color,
          stroke: "#d7f0dc",
          "stroke-width": 1.4,
          filter: "url(#scene-shadow)",
        }),
      );
      body.append(
        svg("rect", {
          x: -8,
          y: -8,
          width: 15,
          height: 16,
          rx: 3,
          fill: "#26352e",
          stroke: "#b9d8c3",
          "stroke-width": 0.8,
        }),
      );
      body.append(
        svg("path", {
          d: "M20,0 L11,-5 L11,5 Z",
          fill: "#f3e7ae",
          stroke: "#fff2c6",
          "stroke-width": 0.8,
        }),
      );
      if (robot.cargo)
        body.append(
          svg("rect", {
            x: -26,
            y: -8,
            width: 8,
            height: 16,
            rx: 1,
            fill: "url(#box-gradient)",
            stroke: "#f0d09a",
            "stroke-width": 1,
          }),
        );
      group.append(body);
    } else {
      const footprint = [
        project(robot.x - 23, robot.y - 17, 1),
        project(robot.x + 23, robot.y - 17, 1),
        project(robot.x + 23, robot.y + 17, 1),
        project(robot.x - 23, robot.y + 17, 1),
      ];
      drawPolygon(group, footprint, `${color}16`, `${color}77`, 1, {
        "stroke-dasharray": "4 4",
      });
      drawCuboid(
        group,
        robot.x - 20,
        robot.y - 14,
        2,
        40,
        28,
        12,
        {
          front: "#242d2a",
          side: "#121918",
          top: color,
          edge: `${color}dd`,
        },
        { filter: "url(#scene-shadow)" },
      );
      if (robot.cargo) {
        const cargo = project(robot.x - 13, robot.y, 17);
        group.append(
          svg("rect", {
            x: cargo.x - 7,
            y: cargo.y - 5,
            width: 14,
            height: 10,
            rx: 2,
            fill: "url(#box-gradient)",
            stroke: "#f0d09a",
            "stroke-width": 1,
          }),
        );
      }
      const top = project(robot.x, robot.y, 14);
      group.append(
        svg("rect", {
          x: top.x - 7,
          y: top.y - 5,
          width: 15,
          height: 8,
          rx: 2,
          fill: "#16201b",
          stroke: "#c9e8d1",
          "stroke-width": 0.8,
        }),
      );
      const nose = project(
        robot.x + Math.cos(robot.heading) * 24,
        robot.y + Math.sin(robot.heading) * 24,
        11,
      );
      const center = project(robot.x, robot.y, 11);
      drawLine(group, center, nose, "#f5eebc", 2, {
        "stroke-linecap": "round",
      });
    }
    const namePoint =
      sceneViewMode === "2d" ? { x: 0, y: -23 } : project(robot.x, robot.y, 35);
    group.append(
      svg("rect", {
        x: namePoint.x - 27,
        y: namePoint.y - 8,
        width: 54,
        height: 14,
        rx: 4,
        fill: "#121a17ee",
        stroke: `${color}77`,
      }),
    );
    drawText(group, namePoint.x, namePoint.y + 1, robot.id, "#e0eae3", 7, {
      "font-weight": 700,
    });
    if (robot.status === "yielding" || robot.status === "waiting") {
      drawText(
        group,
        namePoint.x,
        namePoint.y - 11,
        robot.status === "waiting" ? "WAITING" : "YIELDING",
        "#f0c87c",
        7,
        { "font-weight": 800, "letter-spacing": 0.6 },
      );
    }
    group.onclick = () => selectRobot(robot.id);
    group.onkeydown = (event) => {
      if (event.key === "Enter" || event.key === " ") selectRobot(robot.id);
    };
  });
  for (const group of [...robotLayer.children]) {
    if (!state.robots.some((robot) => robot.id === group.dataset.robotId))
      group.remove();
  }
}

function renderScene() {
  if (!state) return;
  if (!sceneReady) initializeScene();
  renderSceneLocations();
  renderSceneRoutes();
  renderSceneSensors();
  renderSceneActors();
  $("#scene-coordinates").textContent =
    `100 × 64 m · ${state.robots.length} AMRs · ${state.obstacles.length} dynamic tracks`;
}

function renderOverviewMap() {
  const layer = $("#overview-live");
  layer.replaceChildren();
  state.robots.forEach((robot, index) => {
    const color = ROBOT_COLORS[index % ROBOT_COLORS.length];
    const hasRoute =
      robot.route?.length && (robot.missionId || robot.traffic || robot.phase);
    if (hasRoute) {
      const points = [
        { x: robot.x, y: robot.y },
        ...robot.route.slice(robot.routeIndex || 0),
      ];
      layer.append(
        svg("polyline", {
          points: pointsString(points),
          fill: "none",
          stroke: robot.traffic ? "#efbd70" : color,
          "stroke-width": 4,
          "stroke-opacity": 0.7,
          "stroke-dasharray": "12 8",
          "stroke-linecap": "round",
        }),
      );
    }
  });
  state.obstacles.forEach((obstacle) => {
    layer.append(
      svg("circle", {
        cx: obstacle.x,
        cy: obstacle.y,
        r: obstacle.kind === "person" ? 11 : 15,
        fill: obstacle.kind === "person" ? "#e8b66c" : "#9c86c4",
        stroke: "#e7f0e9",
        "stroke-width": 2,
      }),
    );
  });
  state.robots.forEach((robot, index) => {
    const color = ROBOT_COLORS[index % ROBOT_COLORS.length];
    const group = svg("g", {
      class: "overview-robot",
      "data-robot-id": robot.id,
      role: "button",
      tabindex: "0",
      "aria-label": `${robot.name}, ${robot.status}`,
    });
    group.append(
      svg("circle", {
        cx: robot.x,
        cy: robot.y,
        r: 17,
        fill: "#101815",
        stroke: color,
        "stroke-width": 4,
      }),
      svg("circle", { cx: robot.x, cy: robot.y, r: 6, fill: color }),
      svg(
        "text",
        {
          x: robot.x,
          y: robot.y + 30,
          fill: "#e0e9e3",
          "font-size": 10,
          "font-weight": 700,
          "text-anchor": "middle",
        },
        robot.id,
      ),
    );
    group.addEventListener("click", () => {
      selectRobot(robot.id);
      navigateTo("live-map");
    });
    layer.append(group);
  });
}

function locationName(id) {
  return (
    state.warehouse.locations.find((location) => location.id === id)?.name ||
    state.warehouse.stations.find((location) => location.id === id)?.name ||
    id
  );
}

function missionByRobot(robot) {
  return state.missions.find((mission) => mission.id === robot.missionId);
}

function renderMetrics() {
  const active = state.robots.filter((robot) =>
    [
      "enroute",
      "avoiding",
      "yielding",
      "waiting",
      "parking",
      "blocked",
    ].includes(robot.status),
  ).length;
  const available = state.robots.filter(
    (robot) => robot.status === "idle",
  ).length;
  const activeMissions = state.missions.filter((mission) =>
    ["assigned", "in-progress"].includes(mission.status),
  ).length;
  $("#metric-active").textContent = `${active} / ${state.robots.length}`;
  $("#metric-available").textContent = `${available} ready for work`;
  $("#metric-missions").textContent = String(activeMissions).padStart(2, "0");
  $("#metric-queued").textContent = `${state.stats.queued} waiting in queue`;
  $("#metric-completed").textContent = String(state.stats.completed).padStart(
    2,
    "0",
  );
  $("#metric-yields").textContent =
    `${state.stats.yields} traffic yields · ${state.stats.deadlocks} recoveries`;
  $("#metric-battery").textContent = `${state.stats.averageBattery}%`;
  $("#metric-charging").textContent =
    `${state.stats.charging} charging · ${state.stats.replans} route replans`;
  $("#nav-robot-count").textContent = String(state.robots.length).padStart(
    2,
    "0",
  );
  $("#nav-mission-count").textContent = String(
    state.stats.queued + activeMissions,
  ).padStart(2, "0");
  $("#queue-count").textContent = String(state.stats.queued + activeMissions);
  $("#all-mission-count").textContent = String(state.missions.length);
  $("#yield-count").textContent = String(
    state.robots.filter((robot) => robot.traffic).length,
  );
  $("#fleet-total").textContent = String(state.robots.length);
  $("#fleet-moving").textContent = String(active);
  $("#fleet-tracks").textContent = String(
    new Set(
      state.robots.flatMap(
        (robot) => robot.sensors?.tracks.map((track) => track.id) || [],
      ),
    ).size,
  );
  $("#fleet-charging").textContent =
    `${state.stats.charging} / ${state.robots.filter((robot) => robot.battery < 25).length}`;
  $("#analytics-replans").textContent = String(state.stats.replans);
  $("#analytics-yields").textContent = String(state.stats.yields);
  $("#analytics-recoveries").textContent = String(state.stats.deadlocks);
  const max = Math.max(
    1,
    state.stats.replans,
    state.stats.yields,
    state.stats.deadlocks,
  );
  $("#replan-meter").style.width =
    `${Math.min(100, (state.stats.replans / max) * 100)}%`;
  $("#yield-meter").style.width =
    `${Math.min(100, (state.stats.yields / max) * 100)}%`;
  $("#recovery-meter").style.width =
    `${Math.min(100, (state.stats.deadlocks / max) * 100)}%`;
  $("#pause-label").textContent = state.running
    ? "Pause simulation"
    : "Resume simulation";
  $("#pause-icon").textContent = state.running ? "Ⅱ" : "▶";
}

function renderQueuePreview() {
  const root = $("#overview-queue");
  root.replaceChildren();
  const missions = [...state.missions]
    .filter((mission) => !["completed", "cancelled"].includes(mission.status))
    .sort(
      (a, b) =>
        b.priority - a.priority || a.createdAt.localeCompare(b.createdAt),
    )
    .slice(0, 4);
  if (!missions.length) {
    const empty = document.createElement("div");
    empty.className = "empty-queue";
    empty.textContent = "No open jobs. Create a mission to dispatch the fleet.";
    root.append(empty);
    return;
  }
  for (const mission of missions) {
    const row = document.createElement("div");
    row.className = "queue-card";
    const mark = document.createElement("div");
    mark.className = `queue-priority-mark ${mission.priorityLabel.toLowerCase()}`;
    mark.textContent =
      mission.priority === 3 ? "↑" : mission.priority === 1 ? "↓" : "·";
    const details = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = `${mission.id} · ${mission.typeLabel}`;
    const description = document.createElement("small");
    description.textContent = `${mission.itemName} · ${mission.originName} → ${mission.destinationName}`;
    details.append(name, description);
    const status = document.createElement("span");
    status.className = "queue-card-state";
    status.textContent = mission.status.replace("-", " ");
    row.append(mark, details, status);
    root.append(row);
  }
}

function renderMissions() {
  const search = ($("#mission-search")?.value || "").trim().toLowerCase();
  const filter = $("#mission-status-filter")?.value || "all";
  const visible = [...state.missions]
    .filter((mission) => filter === "all" || mission.status === filter)
    .filter(
      (mission) =>
        !search ||
        [
          mission.id,
          mission.typeLabel,
          mission.itemName,
          mission.originName,
          mission.destinationName,
        ].some((value) => value.toLowerCase().includes(search)),
    )
    .sort(
      (a, b) =>
        b.priority - a.priority || b.createdAt.localeCompare(a.createdAt),
    );
  const body = $("#mission-table-full");
  body.replaceChildren();
  if (!visible.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 9;
    cell.className = "empty-state";
    cell.textContent = state.missions.length
      ? "No missions match this filter."
      : "No missions yet. Create a mission to start moving inventory.";
    row.append(cell);
    body.append(row);
    return;
  }
  for (const mission of visible) {
    const row = document.createElement("tr");
    const values = [
      { text: mission.id, className: "mission-id" },
      { text: mission.typeLabel, className: "mission-type-tag" },
      {
        text: `${mission.itemName}\n${mission.quantity} unit${mission.quantity === 1 ? "" : "s"}`,
        className: "",
      },
      { text: mission.originName, className: "route-cell" },
      { text: mission.destinationName, className: "route-cell" },
      { text: mission.robotId || "Unassigned", className: "" },
    ];
    for (let index = 0; index < values.length; index++) {
      const cell = document.createElement("td");
      if (index === 2) {
        const name = document.createElement("span");
        name.textContent = mission.itemName;
        const quantity = document.createElement("span");
        quantity.className = "mission-qty";
        quantity.textContent = `${mission.quantity} unit${mission.quantity === 1 ? "" : "s"}`;
        cell.append(name, quantity);
      } else {
        cell.textContent = values[index].text;
        cell.className = values[index].className;
      }
      row.append(cell);
    }
    const priority = document.createElement("td");
    const priorityTag = document.createElement("span");
    priorityTag.className = `priority ${mission.priorityLabel.toLowerCase()}`;
    priorityTag.textContent = mission.priorityLabel;
    priority.append(priorityTag);
    row.append(priority);
    const status = document.createElement("td");
    const statusTag = document.createElement("span");
    statusTag.className = `mission-status ${mission.status}`;
    statusTag.textContent = mission.status.replace("-", " ");
    status.append(statusTag);
    row.append(status);
    const action = document.createElement("td");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "cancel-mission";
    cancel.textContent = "Cancel";
    cancel.disabled =
      mission.pickedUp || ["completed", "cancelled"].includes(mission.status);
    cancel.title = cancel.disabled
      ? "A picked-up or completed mission cannot be cancelled."
      : "Cancel mission and release rack reservations";
    cancel.addEventListener("click", () => cancelMission(mission.id));
    action.append(cancel);
    row.append(action);
    body.append(row);
  }
}

function robotStatusText(robot) {
  if (robot.status === "yielding")
    return `Yielding to ${robot.traffic?.winnerId || "traffic"}`;
  if (robot.status === "waiting")
    return `Waiting at ${robot.traffic?.bayId || "passing bay"}`;
  if (robot.phase === "charge") return "Returning to charge";
  if (robot.phase === "parking") return "Returning to parking bay";
  const mission = missionByRobot(robot);
  return mission
    ? `${robot.phase === "pickup" ? "Collecting" : "Delivering"} · ${robot.phase === "pickup" ? mission.originName : mission.destinationName}`
    : robot.status === "charging"
      ? "Charging at station"
      : "Standby";
}

function renderSensorSummary() {
  const tracks = new Map();
  for (const robot of state.robots) {
    for (const track of robot.sensors?.tracks || [])
      tracks.set(track.id, track);
  }
  const people = [...tracks.values()].filter(
    (track) => track.kind === "person",
  ).length;
  const vehicles = [...tracks.values()].filter(
    (track) => track.kind === "vehicle",
  ).length;
  $("#sensor-summary").replaceChildren(
    sensorStat(people, "worker tracks", "#efbd70"),
    sensorStat(vehicles, "forklift tracks", "#c3a5ed"),
    sensorStat(
      state.robots.filter((robot) => robot.sensors?.lidar.status === "online")
        .length,
      "LiDAR online",
      "#7edbc2",
    ),
    sensorStat(
      state.robots.filter((robot) => robot.sensors?.camera.status === "online")
        .length,
      "cameras online",
      "#8bbcf0",
    ),
  );
  $("#traffic-summary").innerHTML =
    `<span>Shared routes <strong>${state.robots.filter((robot) => robot.missionId).length}</strong></span><span>Early detours <strong>${state.stats.replans}</strong></span><span>Yield bays <strong>${state.robots.filter((robot) => robot.traffic).length}</strong></span>`;
}

function sensorStat(value, label, color) {
  const element = document.createElement("div");
  element.className = "sensor-stat";
  const number = document.createElement("strong");
  number.style.color = color;
  number.textContent = String(value).padStart(2, "0");
  const caption = document.createElement("small");
  caption.textContent = label;
  element.append(number, caption);
  return element;
}

function eventTime(value) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(value));
}

function renderEvents() {
  const recent = state.events.slice(0, 8);
  renderEventList($("#overview-events"), recent.slice(0, 4));
  const full = $("#analytics-events");
  full.replaceChildren();
  for (const event of recent) {
    const row = document.createElement("div");
    row.className = "analytics-event";
    const time = document.createElement("time");
    time.textContent = eventTime(event.time);
    const message = document.createElement("p");
    message.textContent = event.message;
    const tag = document.createElement("span");
    tag.textContent = event.robotId || event.level.toUpperCase();
    row.append(time, message, tag);
    full.append(row);
  }
}

function renderEventList(root, events) {
  root.replaceChildren();
  if (!events.length) {
    const empty = document.createElement("div");
    empty.className = "empty-queue";
    empty.textContent = "No activity yet.";
    root.append(empty);
    return;
  }
  for (const event of events) {
    const row = document.createElement("div");
    row.className = "event-row";
    const icon = document.createElement("div");
    icon.className = `event-symbol ${event.level}`;
    icon.textContent =
      event.level === "success" ? "✓" : event.level === "warning" ? "!" : "↗";
    const details = document.createElement("div");
    const message = document.createElement("div");
    message.className = "event-message";
    message.textContent = event.message;
    const time = document.createElement("div");
    time.className = "event-time";
    time.textContent = eventTime(event.time);
    details.append(message, time);
    row.append(icon, details);
    root.append(row);
  }
}

function renderRightOfWay() {
  const root = $("#right-of-way-list");
  root.replaceChildren();
  const yielding = state.robots.filter((robot) => robot.traffic);
  if (!yielding.length) {
    const empty = document.createElement("div");
    empty.className = "no-traffic";
    empty.textContent =
      "No route conflicts. Robots share live positions and reservations.";
    root.append(empty);
    return;
  }
  for (const robot of yielding) {
    const row = document.createElement("div");
    row.className = "right-of-way-row";
    const icon = document.createElement("span");
    icon.className = `right-of-way-icon ${robot.status === "waiting" ? "waiting" : ""}`;
    icon.textContent = "⇢";
    const details = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = `${robot.id} yielding to ${robot.traffic.winnerId}`;
    const explanation = document.createElement("small");
    const mission = missionByRobot(robot);
    explanation.textContent = `${mission?.priorityLabel || "Service"} priority · ${WAREHOUSE_BAY_NAME(robot.traffic.bayId)} · waits for corridor to clear`;
    details.append(title, explanation);
    row.append(icon, details);
    root.append(row);
  }
}

function WAREHOUSE_BAY_NAME(id) {
  return (
    state.warehouse.holdingBays.find((bay) => bay.id === id)?.name ||
    "clear passing position"
  );
}

function renderRobotSelect() {
  const select = $("#selected-robot");
  const prior = selectedRobotId || select.value;
  select.replaceChildren();
  for (const robot of state.robots) {
    const option = document.createElement("option");
    option.value = robot.id;
    option.textContent = robot.id;
    select.append(option);
  }
  if (state.robots.some((robot) => robot.id === prior)) select.value = prior;
  else select.value = state.robots[0]?.id || "";
  selectedRobotId = select.value;
}

function renderSelectedRobot() {
  const robot =
    state.robots.find((item) => item.id === selectedRobotId) || state.robots[0];
  if (!robot) return;
  const mission = missionByRobot(robot);
  const root = $("#selected-robot-panel");
  root.replaceChildren();
  const title = document.createElement("div");
  title.className = "selected-title";
  const avatar = document.createElement("span");
  avatar.className = "robot-avatar";
  avatar.textContent = "⌖";
  const name = document.createElement("div");
  const strong = document.createElement("strong");
  strong.textContent = `${robot.name} · ${robot.id}`;
  const small = document.createElement("small");
  small.textContent = robotStatusText(robot);
  name.append(strong, small);
  title.append(avatar, name);
  root.append(title);
  const metrics = document.createElement("div");
  metrics.className = "selected-metrics";
  metrics.append(
    selectedMetric("Battery", `${Math.round(robot.battery)}%`),
    selectedMetric("Priority", mission?.priorityLabel || "—"),
    selectedMetric("Route re-plans", String(robot.replanCount || 0)),
    selectedMetric("Shared tracks", String(robot.sensors?.tracks.length || 0)),
  );
  root.append(metrics);
  const task = document.createElement("div");
  task.className = "fleet-task-box";
  const label = document.createElement("span");
  label.textContent = mission
    ? `${mission.id} · ${mission.typeLabel}`
    : robot.phase === "charge"
      ? "Battery service"
      : "Current assignment";
  const text = document.createElement("strong");
  text.textContent = mission
    ? `${mission.itemName} · ${mission.originName} → ${mission.destinationName}`
    : robotStatusText(robot);
  task.append(label, text);
  root.append(task);
  const tracks = document.createElement("div");
  tracks.className = "sensor-tracks";
  for (const track of robot.sensors?.tracks || []) {
    const line = document.createElement("div");
    line.className = "sensor-track-row";
    const trackLabel = document.createElement("span");
    trackLabel.textContent = `${track.kind === "person" ? "Worker" : "Forklift"} · ${track.id}`;
    const distance = document.createElement("strong");
    distance.textContent = `${track.distance} m · ${(track.confidence * 100).toFixed(0)}%`;
    line.append(trackLabel, distance);
    tracks.append(line);
  }
  if (!tracks.childElementCount) {
    const empty = document.createElement("div");
    empty.className = "sensor-track-empty";
    empty.textContent = "No obstacles in this robot's sensor range.";
    tracks.append(empty);
  }
  root.append(tracks);
}

function selectedMetric(label, value) {
  const element = document.createElement("div");
  element.className = "selected-metric";
  const caption = document.createElement("span");
  caption.textContent = label;
  const strong = document.createElement("strong");
  strong.textContent = value;
  element.append(caption, strong);
  return element;
}

function renderFleetDetails() {
  const root = $("#fleet-detail-grid");
  root.replaceChildren();
  state.robots.forEach((robot, index) => {
    const card = document.createElement("article");
    card.className = "panel fleet-detail-card";
    const heading = document.createElement("div");
    heading.className = "panel-heading";
    const identity = document.createElement("div");
    identity.className = "fleet-detail-top";
    const label = document.createElement("div");
    label.className = "panel-title";
    label.textContent = `${robot.name} · ${robot.id}`;
    const status = document.createElement("span");
    status.className = `mission-status ${robot.status}`;
    status.textContent = robot.status.replace("-", " ");
    identity.append(label, status);
    heading.append(identity);
    card.append(heading);

    const battery = document.createElement("div");
    battery.className = "battery-block";
    const percentage = document.createElement("div");
    percentage.className = "battery-value";
    percentage.textContent = `${Math.round(robot.battery)}% battery`;
    const track = document.createElement("div");
    track.className = "battery-track fleet-battery-track";
    const fill = document.createElement("div");
    fill.className = `battery-fill${robot.battery < 25 ? " low" : ""}`;
    fill.style.width = `${robot.battery}%`;
    track.append(fill);
    battery.append(percentage, track);
    card.append(battery);

    const task = document.createElement("div");
    task.className = "fleet-task-box";
    const taskLabel = document.createElement("span");
    const mission = missionByRobot(robot);
    taskLabel.textContent = mission
      ? `${mission.id} · ${mission.typeLabel}`
      : "CURRENT STATUS";
    const taskName = document.createElement("strong");
    taskName.textContent = mission
      ? `${mission.itemName} · ${mission.originName} → ${mission.destinationName}`
      : robotStatusText(robot);
    task.append(taskLabel, taskName);
    card.append(task);

    const telemetry = document.createElement("div");
    telemetry.className = "fleet-sensor-pills";
    const detections = robot.sensors?.tracks.length || 0;
    [
      `LiDAR · ${robot.sensors?.lidar.status || "offline"}`,
      `Camera · ${robot.sensors?.camera.status || "offline"}`,
      `${detections} fused tracks`,
      `${Math.round(robot.x)}, ${Math.round(robot.y)} m`,
      `Priority · ${mission?.priorityLabel || "—"}`,
    ].forEach((text) => {
      const pill = document.createElement("span");
      pill.className = "sensor-pill";
      pill.textContent = text;
      telemetry.append(pill);
    });
    card.append(telemetry);

    const actions = document.createElement("div");
    actions.className = "fleet-card-actions";
    if (mission) {
      actions.append(
        actionButton(robot.status === "paused" ? "Resume" : "Pause", () =>
          controlRobot(
            robot.id,
            robot.status === "paused" ? "resume" : "pause",
          ),
        ),
        actionButton("Return to charge", () =>
          controlRobot(robot.id, "return-to-charge"),
        ),
      );
    } else if (robot.status !== "charging") {
      actions.append(
        actionButton("Send to charge", () =>
          controlRobot(robot.id, "return-to-charge"),
        ),
      );
    }
    actions.append(
      actionButton("Show in 3D", () => {
        selectedRobotId = robot.id;
        navigateTo("live-map");
        renderSelectedRobot();
      }),
    );
    card.append(actions);
    root.append(card);
  });
}

function actionButton(label, action) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button button-quiet";
  button.textContent = label;
  button.addEventListener("click", action);
  return button;
}

function render(stateUpdate) {
  state = stateUpdate;
  renderMetrics();
  renderOverviewMap();
  renderQueuePreview();
  renderSensorSummary();
  renderMissions();
  renderEvents();
  renderRightOfWay();
  renderRobotSelect();
  renderSelectedRobot();
  renderFleetDetails();
  renderScene();
  updateMissionLocationOptions();
}

function navigateTo(page) {
  if (!$(`#page-${page}`)) page = "overview";
  currentPage = page;
  $$(".view-page").forEach((view) => {
    view.hidden = view.id !== `page-${page}`;
  });
  $$(".nav-link").forEach((link) =>
    link.classList.toggle("active", link.dataset.page === page),
  );
  const titles = {
    overview: "Operations overview",
    "live-map": "Warehouse simulation",
    missions: "Mission control",
    fleet: "Robot fleet",
    analytics: "Analytics & event log",
  };
  $("#breadcrumb-current").textContent = titles[page];
  $("#mobile-nav").value = page;
  history.replaceState(null, "", `#${page}`);
}

function selectRobot(id) {
  selectedRobotId = id;
  $("#selected-robot").value = id;
  renderSelectedRobot();
  showToast(`${id} selected · telemetry and shared sensor tracks updated.`);
}

function updateMissionLocationOptions() {
  if (!state || !$("#mission-type")) return;
  const type = $("#mission-type").value;
  const rules = MISSION_RULES[type] || MISSION_RULES.putaway;
  const locations = state.warehouse.locations;
  const originSelect = $("#origin");
  const destinationSelect = $("#destination");
  const priorOrigin = originSelect.value;
  const priorDestination = destinationSelect.value;
  const originOptions = locations
    .filter(
      (location) =>
        rules.origin.includes(location.kind) &&
        (!rules.originIds || rules.originIds.includes(location.id)),
    )
    .filter((location) => {
      const slot = state.inventory.find((item) => item.slotId === location.id);
      return !slot || slot.quantity > slot.reserved;
    });
  originSelect.replaceChildren(
    ...originOptions.map((location) => option(location.id, location.name)),
  );
  const priorSource = state.inventory.find(
    (slot) => slot.slotId === priorOrigin,
  );
  const priorHasStock =
    !priorSource || priorSource.quantity > priorSource.reserved;
  if (
    originOptions.some((location) => location.id === priorOrigin) &&
    priorHasStock
  ) {
    originSelect.value = priorOrigin;
  } else if (type === "putaway") {
    originSelect.value = "inbound";
  } else {
    const stocked = originOptions.find((location) => {
      const slot = state.inventory.find((item) => item.slotId === location.id);
      return slot && slot.quantity > slot.reserved;
    });
    originSelect.value = stocked?.id || originOptions[0]?.id || "";
  }

  const sourceSlot = state.inventory.find(
    (slot) => slot.slotId === originSelect.value,
  );
  const defaultSku = sourceSlot?.sku || state.catalog[0]?.sku;
  const quantity = Math.max(1, Number($("#quantity").value) || 1);
  const destinationOptions = locations.filter((location) => {
    if (
      !rules.destination.includes(location.kind) ||
      (rules.destinationIds && !rules.destinationIds.includes(location.id)) ||
      location.id === originSelect.value
    )
      return false;
    const slot = state.inventory.find((item) => item.slotId === location.id);
    if (!slot) return true;
    return (
      (!slot.quantity || slot.sku === defaultSku) &&
      slot.quantity + slot.reservedSpace + quantity <= slot.capacity
    );
  });
  destinationSelect.replaceChildren(
    ...destinationOptions.map((location) => option(location.id, location.name)),
  );
  if (destinationOptions.some((location) => location.id === priorDestination))
    destinationSelect.value = priorDestination;
  else if (type === "putaway") destinationSelect.value = "A-01";
  else if (type === "replenish") destinationSelect.value = "assembly";
  else if (type === "dispatch") destinationSelect.value = "outbound";
  else if (type === "transfer")
    destinationSelect.value = destinationOptions[0]?.id || "";
  const sourceStock = sourceSlot
    ? sourceSlot.quantity - sourceSlot.reserved
    : 8;
  $("#quantity").max = String(Math.max(1, Math.min(8, sourceStock)));
  $("#inventory-hint").textContent = sourceSlot
    ? `${sourceSlot.name} has ${sourceStock} available; material is selected automatically.`
    : "The nearest eligible AMR is assigned automatically; material selection is handled by the rack slot.";
}

function option(value, text) {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = text;
  return element;
}

function openMissionDialog() {
  $("#mission-form").reset();
  $("#form-error").textContent = "";
  updateMissionLocationOptions();
  $("#mission-dialog").showModal();
}

async function submitMission(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    const result = await api("/api/missions", {
      method: "POST",
      body: JSON.stringify({
        type: form.get("type"),
        origin: form.get("origin"),
        destination: form.get("destination"),
        quantity: Number(form.get("quantity")),
        priority: Number(form.get("priority")),
      }),
    });
    render(result.state);
    $("#mission-dialog").close();
    navigateTo("missions");
    showToast(
      `${result.mission.id} ${result.mission.status}: ${result.mission.quantity} × ${result.mission.itemName}`,
    );
  } catch (error) {
    $("#form-error").textContent = error.message;
  }
}

async function cancelMission(id) {
  try {
    const result = await api(`/api/missions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    render(result.state);
    showToast(`${id} cancelled and material reservations released.`);
  } catch (error) {
    showToast(error.message, true);
  }
}

async function controlRobot(id, action) {
  try {
    const result = await api(`/api/robots/${encodeURIComponent(id)}/control`, {
      method: "POST",
      body: JSON.stringify({ action }),
    });
    render(result);
    showToast(`${id}: ${action.replaceAll("-", " ")}.`);
  } catch (error) {
    showToast(error.message, true);
  }
}

async function runAction(url, body, message) {
  try {
    const result = await api(url, {
      method: "POST",
      body: JSON.stringify(body),
    });
    render(result.state || result);
    showToast(message);
  } catch (error) {
    showToast(error.message, true);
  }
}

function showToast(message, error = false) {
  const region = $("#toast-region");
  region.replaceChildren();
  const toast = document.createElement("div");
  toast.className = `toast${error ? " error" : ""}`;
  toast.textContent = message;
  region.append(toast);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.remove(), 3500);
}

function setSceneView() {
  const width = 1150 / sceneZoom;
  const height = 690 / sceneZoom;
  const x = 100 + (1150 - width) / 2 - scenePanX;
  const y = (690 - height) / 2 - scenePanY;
  $("#warehouse-scene").setAttribute("viewBox", `${x} ${y} ${width} ${height}`);
}

function setSceneViewMode(mode) {
  if (mode !== "2d" && mode !== "3d") return;
  sceneViewMode = mode;
  sceneAngle = 0;
  scenePanX = 0;
  scenePanY = 0;
  $("#view-3d").classList.toggle("active", mode === "3d");
  $("#view-2d").classList.toggle("active", mode === "2d");
  $("#view-3d").setAttribute("aria-pressed", String(mode === "3d"));
  $("#view-2d").setAttribute("aria-pressed", String(mode === "2d"));
  $(".scene-toolbar .panel-subtitle").textContent =
    mode === "3d"
      ? "Drag to orbit · scroll to zoom · select an AMR to inspect its mission and sensors"
      : "Top-down floor plan · drag to pan · scroll to zoom · select an AMR to inspect its mission";
  initializeScene();
  renderScene();
}

function bindSceneControls() {
  const scene = $("#warehouse-scene");
  scene.addEventListener("pointerdown", (event) => {
    if (event.target.closest("[data-robot-id]")) return;
    dragState = {
      x: event.clientX,
      y: event.clientY,
      angle: sceneAngle,
      panX: scenePanX,
      panY: scenePanY,
    };
    scene.classList.add("dragging");
    scene.setPointerCapture(event.pointerId);
  });
  scene.addEventListener("pointermove", (event) => {
    if (!dragState) return;
    if (sceneViewMode === "3d") {
      sceneAngle = dragState.angle + (event.clientX - dragState.x) * 0.006;
      scenePanY = dragState.panY + (dragState.y - event.clientY) / sceneZoom;
    } else {
      scenePanX = dragState.panX + (event.clientX - dragState.x) / sceneZoom;
      scenePanY = dragState.panY + (event.clientY - dragState.y) / sceneZoom;
    }
    setSceneView();
    initializeScene();
    renderScene();
  });
  const endDrag = () => {
    dragState = null;
    scene.classList.remove("dragging");
  };
  scene.addEventListener("pointerup", endDrag);
  scene.addEventListener("pointercancel", endDrag);
  scene.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      sceneZoom = Math.max(
        0.8,
        Math.min(1.7, sceneZoom + (event.deltaY < 0 ? 0.08 : -0.08)),
      );
      setSceneView();
    },
    { passive: false },
  );
  $("#scene-zoom-in").addEventListener("click", () => {
    sceneZoom = Math.min(1.7, sceneZoom + 0.12);
    setSceneView();
  });
  $("#scene-zoom-out").addEventListener("click", () => {
    sceneZoom = Math.max(0.8, sceneZoom - 0.12);
    setSceneView();
  });
  $("#view-3d").addEventListener("click", () => setSceneViewMode("3d"));
  $("#view-2d").addEventListener("click", () => setSceneViewMode("2d"));
  const scenePanel = $(".scene-panel");
  const fullscreenButton = $("#scene-fullscreen");
  fullscreenButton.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await scenePanel.requestFullscreen();
      }
    } catch (error) {
      showToast(`Could not change fullscreen mode: ${error.message}`, true);
    }
  });
  document.addEventListener("fullscreenchange", () => {
    const fullscreen = document.fullscreenElement === scenePanel;
    fullscreenButton.setAttribute(
      "aria-label",
      fullscreen ? "Exit full screen" : "Toggle full screen",
    );
    fullscreenButton.textContent = fullscreen ? "⤢" : "⛶";
    renderScene();
  });
  $("#map-reset-view").addEventListener("click", () => {
    sceneZoom = 1;
    sceneAngle = 0;
    scenePanX = 0;
    scenePanY = 0;
    setSceneView();
    if (sceneReady) initializeScene();
    renderScene();
  });
  $("#toggle-lidar").addEventListener("change", renderSceneSensors);
  $("#toggle-camera").addEventListener("change", renderSceneSensors);
  $("#toggle-inventory").addEventListener("change", renderSceneLocations);
  $("#selected-robot").addEventListener("change", (event) => {
    selectedRobotId = event.target.value;
    renderSelectedRobot();
  });
}

function bindControls() {
  $$("[data-page]").forEach((control) => {
    control.addEventListener("click", (event) => {
      event.preventDefault();
      navigateTo(control.dataset.page);
    });
  });
  $$("[data-create-mission]").forEach((button) =>
    button.addEventListener("click", openMissionDialog),
  );
  $("#mobile-nav").addEventListener("change", (event) =>
    navigateTo(event.target.value),
  );
  $("#pause-simulation").addEventListener("click", () =>
    runAction("/api/simulation/toggle", {}, "Simulation state updated."),
  );
  $("#reset-simulation").addEventListener("click", async () => {
    if (
      window.confirm("Reset the simulated warehouse, inventory, and missions?")
    ) {
      await runAction(
        "/api/simulation/reset",
        {},
        "Warehouse simulation reset.",
      );
    }
  });
  $("#mission-type").addEventListener("change", updateMissionLocationOptions);
  $("#origin").addEventListener("change", updateMissionLocationOptions);
  $("#quantity").addEventListener("input", updateMissionLocationOptions);
  $("#mission-form").addEventListener("submit", submitMission);
  $("#close-dialog").addEventListener("click", () =>
    $("#mission-dialog").close(),
  );
  $("#cancel-dialog").addEventListener("click", () =>
    $("#mission-dialog").close(),
  );
  $("#mission-search").addEventListener("input", renderMissions);
  $("#mission-status-filter").addEventListener("change", renderMissions);
  $$("[data-obstacle]").forEach((button) =>
    button.addEventListener("click", () => {
      const kind = button.dataset.obstacle;
      runAction(
        "/api/scenarios/obstacle",
        { kind },
        `${kind === "person" ? "Worker" : "Forklift"} added to the shared world model.`,
      );
    }),
  );
  bindSceneControls();
}

function setConnection(connected) {
  const dot = $("#connection-dot");
  dot.style.background = connected ? "" : "#ed8f7e";
  dot.style.boxShadow = connected ? "" : "0 0 8px #ed8f7e55";
  $("#connection-label").textContent = connected ? "Connected" : "Reconnecting";
  $(".connection").classList.toggle("offline", !connected);
}

function startClock() {
  const format = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const update = () => {
    $("#clock").textContent = format.format(new Date());
  };
  update();
  setInterval(update, 1000);
}

async function start() {
  bindControls();
  startClock();
  try {
    state = await api("/api/state");
    initializeOverviewMap();
    if (state.robots.length) selectedRobotId = state.robots[0].id;
    render(state);
    navigateTo(location.hash.slice(1) || "overview");
    setConnection(true);
    const events = new EventSource(`${API_BASE_URL}/api/events`);
    events.onopen = () => setConnection(true);
    events.onmessage = (message) => render(JSON.parse(message.data));
    events.onerror = () => setConnection(false);
  } catch (error) {
    setConnection(false);
    showToast(error.message, true);
  }
}

start();
