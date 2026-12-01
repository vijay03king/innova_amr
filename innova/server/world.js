const RACKS = [
  {
    id: "rack-a",
    code: "A",
    x: 180,
    y: 80,
    width: 140,
    depth: 160,
    height: 110,
    label: "RACK A",
  },
  {
    id: "rack-b",
    code: "B",
    x: 430,
    y: 80,
    width: 140,
    depth: 160,
    height: 110,
    label: "RACK B",
  },
  {
    id: "rack-c",
    code: "C",
    x: 680,
    y: 80,
    width: 140,
    depth: 160,
    height: 110,
    label: "RACK C",
  },
  {
    id: "rack-d",
    code: "D",
    x: 180,
    y: 400,
    width: 140,
    depth: 160,
    height: 110,
    label: "RACK D",
  },
  {
    id: "rack-e",
    code: "E",
    x: 430,
    y: 400,
    width: 140,
    depth: 160,
    height: 110,
    label: "RACK E",
  },
  {
    id: "rack-f",
    code: "F",
    x: 680,
    y: 400,
    width: 140,
    depth: 160,
    height: 110,
    label: "RACK F",
  },
];

const STATIONS = [
  {
    id: "inbound",
    name: "Receiving dock",
    shortName: "Receiving",
    x: 80,
    y: 120,
    kind: "dock",
  },
  {
    id: "assembly",
    name: "Assembly",
    shortName: "Assembly",
    x: 380,
    y: 320,
    kind: "station",
  },
  {
    id: "packing",
    name: "Packing",
    shortName: "Packing",
    x: 620,
    y: 320,
    kind: "station",
  },
  {
    id: "outbound",
    name: "Shipping dock",
    shortName: "Shipping",
    x: 920,
    y: 520,
    kind: "dock",
  },
  {
    id: "charger-west",
    name: "West charge station",
    shortName: "Charge W",
    x: 80,
    y: 520,
    kind: "charging",
  },
  {
    id: "charger-east",
    name: "East charge station",
    shortName: "Charge E",
    x: 920,
    y: 120,
    kind: "charging",
  },
];

const STORAGE_SLOTS = [
  { id: "A-01", rackId: "rack-a", name: "Rack A / A-01", x: 340, y: 120 },
  { id: "A-02", rackId: "rack-a", name: "Rack A / A-02", x: 340, y: 200 },
  { id: "B-01", rackId: "rack-b", name: "Rack B / B-01", x: 400, y: 120 },
  { id: "B-02", rackId: "rack-b", name: "Rack B / B-02", x: 400, y: 200 },
  { id: "C-01", rackId: "rack-c", name: "Rack C / C-01", x: 660, y: 120 },
  { id: "C-02", rackId: "rack-c", name: "Rack C / C-02", x: 660, y: 200 },
  { id: "D-01", rackId: "rack-d", name: "Rack D / D-01", x: 340, y: 380 },
  { id: "D-02", rackId: "rack-d", name: "Rack D / D-02", x: 340, y: 460 },
  { id: "E-01", rackId: "rack-e", name: "Rack E / E-01", x: 400, y: 380 },
  { id: "E-02", rackId: "rack-e", name: "Rack E / E-02", x: 400, y: 460 },
  { id: "F-01", rackId: "rack-f", name: "Rack F / F-01", x: 660, y: 380 },
  { id: "F-02", rackId: "rack-f", name: "Rack F / F-02", x: 660, y: 460 },
];

const PARKING_BAYS = [
  { id: "bay-west", name: "West pullout", x: 100, y: 320 },
  { id: "bay-north", name: "North pullout", x: 360, y: 280 },
  { id: "bay-east", name: "East pullout", x: 900, y: 320 },
  { id: "bay-south", name: "South pullout", x: 640, y: 360 },
];

const HOLDING_BAYS = [
  { id: "hold-west", name: "West passing bay", x: 120, y: 360 },
  { id: "hold-north-west", name: "North-west passing bay", x: 360, y: 260 },
  { id: "hold-north-east", name: "North-east passing bay", x: 640, y: 260 },
  { id: "hold-east", name: "East passing bay", x: 880, y: 360 },
  { id: "hold-south-west", name: "South-west passing bay", x: 360, y: 380 },
  { id: "hold-south-east", name: "South-east passing bay", x: 640, y: 380 },
];

const CATALOG = [
  { sku: "BOX-101", name: "Carton · Box 101" },
  { sku: "MTR-204", name: "Motor assembly · Kit 204" },
  { sku: "PKG-030", name: "Packaging cartons" },
  { sku: "FST-008", name: "Fastener tote" },
  { sku: "LBL-012", name: "Label rolls" },
];

const LOCATIONS = [
  ...STATIONS.filter((station) => station.kind !== "charging").map(
    (station) => ({
      id: station.id,
      name: station.name,
      shortName: station.shortName,
      x: station.x,
      y: station.y,
      kind: station.kind,
    }),
  ),
  ...STORAGE_SLOTS.map((slot) => ({
    id: slot.id,
    name: slot.name,
    shortName: slot.id,
    x: slot.x,
    y: slot.y,
    kind: "storage",
    rackId: slot.rackId,
  })),
];

const WAREHOUSE = {
  width: 1000,
  height: 640,
  grid: 40,
  obstacles: RACKS.map((rack) => ({
    id: rack.id,
    x: rack.x,
    y: rack.y,
    width: rack.width,
    height: rack.depth,
    label: rack.label,
  })),
  racks: RACKS,
  stations: STATIONS,
  storageSlots: STORAGE_SLOTS,
  locations: LOCATIONS,
  parkingBays: PARKING_BAYS,
  holdingBays: HOLDING_BAYS,
  laneSegments: [
    { x1: 40, y1: 320, x2: 960, y2: 320 },
    { x1: 120, y1: 280, x2: 880, y2: 280 },
    { x1: 120, y1: 360, x2: 880, y2: 360 },
  ],
};

function createInitialState() {
  const now = new Date().toISOString();
  return {
    schemaVersion: 3,
    running: true,
    tick: 0,
    robots: [
      {
        id: "AMR-01",
        name: "Atlas",
        x: 100,
        y: 320,
        parkingBayId: "bay-west",
        heading: 0,
        battery: 88,
        speed: 30,
        status: "idle",
        missionId: null,
        route: [],
        routeIndex: 0,
        phase: null,
        traffic: null,
        replanCount: 0,
      },
      {
        id: "AMR-02",
        name: "Nova",
        x: 360,
        y: 280,
        parkingBayId: "bay-north",
        heading: 0,
        battery: 72,
        speed: 27,
        status: "idle",
        missionId: null,
        route: [],
        routeIndex: 0,
        phase: null,
        traffic: null,
        replanCount: 0,
      },
      {
        id: "AMR-03",
        name: "Pico",
        x: 900,
        y: 320,
        parkingBayId: "bay-east",
        heading: Math.PI,
        battery: 53,
        speed: 33,
        status: "idle",
        missionId: null,
        route: [],
        routeIndex: 0,
        phase: null,
        traffic: null,
        replanCount: 0,
      },
      {
        id: "AMR-04",
        name: "Bolt",
        x: 640,
        y: 360,
        parkingBayId: "bay-south",
        heading: Math.PI,
        battery: 31,
        speed: 27,
        status: "idle",
        missionId: null,
        route: [],
        routeIndex: 0,
        phase: null,
        traffic: null,
        replanCount: 0,
      },
    ],
    routeReservations: [],
    obstacles: [
      {
        id: "worker-1",
        label: "Worker 01",
        x: 480,
        y: 296,
        vx: 1.1,
        vy: 0,
        radius: 25,
        kind: "person",
        confidence: 0.96,
      },
      {
        id: "worker-2",
        label: "Worker 02",
        x: 720,
        y: 344,
        vx: -0.75,
        vy: 0,
        radius: 25,
        kind: "person",
        confidence: 0.94,
      },
      {
        id: "tug-1",
        label: "Forklift 01",
        x: 540,
        y: 280,
        vx: -0.65,
        vy: 0,
        radius: 34,
        kind: "vehicle",
        confidence: 0.98,
      },
    ],
    inventory: STORAGE_SLOTS.map((slot, index) => ({
      slotId: slot.id,
      sku: CATALOG[index % CATALOG.length].sku,
      quantity: index % 4 === 0 ? 0 : 2 + (index % 3),
      capacity: 8,
      reserved: 0,
      reservedSpace: 0,
    })),
    missions: [],
    events: [
      {
        id: "evt-1",
        time: now,
        level: "info",
        message:
          "Fleet control online. Virtual sensors and shared world model are active.",
      },
      {
        id: "evt-2",
        time: now,
        level: "success",
        message: "4 AMRs connected; warehouse racks and passing bays mapped.",
      },
    ],
    nextMissionNumber: 1,
    nextObstacleNumber: 3,
    metrics: {
      completedToday: 0,
      totalReplans: 0,
      yieldCount: 0,
      deadlockRecoveries: 0,
    },
  };
}

function hydrateState(state) {
  if (!state || ![2, 3].includes(state.schemaVersion))
    return createInitialState();
  const initial = createInitialState();
  const savedRobots = state.robots || [];
  const robots = initial.robots.map((robot) => {
    const saved = savedRobots.find((item) => item.id === robot.id);
    const hydrated = { ...robot, ...saved, speed: robot.speed };
    if (saved) {
      const nearestBay = PARKING_BAYS.map((bay) => ({
        bay,
        distance: Math.hypot(bay.x - hydrated.x, bay.y - hydrated.y),
      })).sort((a, b) => a.distance - b.distance)[0];
      hydrated.parkingBayId =
        saved.parkingBayId ||
        (saved.status === "idle" && nearestBay.distance < 42
          ? nearestBay.bay.id
          : null);
      if (state.schemaVersion === 2 && hydrated.returnTarget === "charging") {
        hydrated.returnTarget = null;
        hydrated.phase = "charge";
        hydrated.status = "waiting";
        hydrated.route = [];
        hydrated.routeIndex = 0;
      }
    }
    return hydrated;
  });
  return {
    ...initial,
    ...state,
    schemaVersion: 3,
    metrics: { ...initial.metrics, ...(state.metrics || {}) },
    robots,
    inventory: initial.inventory.map((slot) => ({
      ...slot,
      ...(state.inventory || []).find((saved) => saved.slotId === slot.slotId),
    })),
  };
}

function addEvent(state, message, level = "info", metadata = {}) {
  state.events.unshift({
    id: `evt-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    time: new Date().toISOString(),
    level,
    message,
    ...metadata,
  });
  state.events = state.events.slice(0, 40);
}

module.exports = {
  CATALOG,
  HOLDING_BAYS,
  LOCATIONS,
  PARKING_BAYS,
  RACKS,
  STORAGE_SLOTS,
  STATIONS,
  WAREHOUSE,
  addEvent,
  createInitialState,
  hydrateState,
};
