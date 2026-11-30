import { describe, expect, it } from "vitest";
import { StreamGrid } from "./stream";
import { findFlight, type FlightRow } from "./flights";
import { marchHorizon } from "../elevation/horizon";

const R = 6378137;
const DEG = Math.PI / 180;
const mx = (lon: number) => R * lon * DEG;
const my = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (lat * DEG) / 2));

describe("StreamGrid", () => {
  const pin = { lat: 38.5347, lon: -105.9937 };
  it("reads a roof as surface minus the flight's own ground", () => {
    const g = new StreamGrid(pin, "x");
    g.reachM = 600;
    const lon = pin.lon + 0.0002;
    g.add(mx(lon), my(pin.lat), 2100, 1, 2); // ground point
    g.add(mx(lon), my(pin.lat), 2108.5, 1, 1); // first return 8.5 m up
    expect(g.sample(pin.lat, lon)).toBeCloseTo(8.5, 1);
  });
  it("drops noise and later returns, and reads 0 where nothing arrived", () => {
    const g = new StreamGrid(pin, "x");
    g.reachM = 600;
    g.add(mx(pin.lon), my(pin.lat), 2100, 1, 2);
    g.add(mx(pin.lon), my(pin.lat), 2150, 1, 18); // high noise
    g.add(mx(pin.lon), my(pin.lat), 2120, 2, 1); // second return
    expect(g.sample(pin.lat, pin.lon)).toBe(0);
    expect(g.sample(pin.lat + 0.003, pin.lon)).toBe(0);
  });
  it("takes the ground from a neighbouring cell under a wide roof", () => {
    const g = new StreamGrid(pin, "x");
    g.reachM = 600;
    g.add(mx(pin.lon + 0.0003), my(pin.lat), 2100, 1, 2); // ground ~26 m east
    g.add(mx(pin.lon), my(pin.lat), 2106, 1, 1);
    expect(g.sample(pin.lat, pin.lon)).toBeCloseTo(6, 1);
  });
});

describe("StreamGrid as rings complete", () => {
  // Downtown Denver, 2026-11-29: a pin under a 10 m tree saw a 90 m tower
  // 152 m east once the 75 m ring was in, and lost it by 150 m (docs/design.md,
  // *Lidar from USGS, live*, *A bar is drawn once*).
  const pin = { lat: 39.7486, lon: -104.9995 };
  const east = (m: number) => pin.lon + m / (111_320 * Math.cos(pin.lat * DEG));
  const at = (g: StreamGrid, m: number, z: number, cls: number) => g.add(mx(east(m)), my(pin.lat), z, 1, cls);
  const flat = () => 1500;
  const bar = (g: StreamGrid) =>
    marchHorizon(flat, pin.lat, pin.lon, 90, {
      maxDistM: 2000,
      startStepM: 40,
      eyeHeightM: 2,
      obstacles: { sample: g.sample, maxDistM: 1500, stepM: 1.1 },
    }).maxAngleDeg;

  it("never takes back a bar: the tower is drawn once its ring is in, and stays", () => {
    const g = new StreamGrid(pin, "x");
    // The 75 m ring, every point: the tree over the pin, then the street (0.3 m
    // above the lowest ground point near it).
    for (let m = -2; m < 75; m += 0.5) {
      at(g, m, 1500, 2);
      at(g, m, m < 6 ? 1510 : 1500.3, 1);
    }
    // Coarse nodes reach further: a point every 8 m, and the tower's top.
    for (let m = 75; m < 300; m += 8) {
      at(g, m, 1500, 2);
      at(g, m, 1500.3, 1);
    }
    for (let m = 150; m < 160; m += 0.5) at(g, m, 1590, 1);
    g.reachM = 75;
    const early = bar(g);
    // The 150 and 300 m rings: the rest of the street.
    for (let m = 75; m < 300; m += 0.5) {
      at(g, m, 1500, 2);
      if (m < 150 || m >= 160) at(g, m, 1500.3, 1);
    }
    g.reachM = 300;
    const late = bar(g);
    expect(late).toBeGreaterThanOrEqual(early - 0.01);
    expect(late).toBeGreaterThan(25); // the 88 m above the eye, 150 m off: 30°
  });

  it("reads unknown outside the completed ring, or where its ground still waits on one", () => {
    const g = new StreamGrid(pin, "x");
    at(g, 120, 1500, 2);
    at(g, 120, 1540, 1);
    at(g, 70, 1530, 1); // a roof with no ground under it yet: its fallback reaches past 75 m
    g.reachM = 75;
    expect(g.sample(pin.lat, east(120))).toBeNaN();
    expect(g.sample(pin.lat, east(70))).toBeNaN();
    g.reachM = 300;
    expect(g.sample(pin.lat, east(120))).toBeCloseTo(40, 1);
    expect(g.sample(pin.lat, east(70))).toBeCloseTo(30, 1);
  });
});

describe("findFlight", () => {
  const rows: FlightRow[] = [
    ["OLD_2010", -107, 38, -105, 39, 2010],
    ["NEW_2020", -107, 38, -105, 39, 2020],
    ["FAR_2021", -90, 30, -89, 31, 2021],
  ];
  // The pin sits 1 km inside the cube's corner, so node 4-0-0-0 (12.5 km) holds it.
  const x0 = mx(-106) - 1000, y0 = my(38.5) - 1000;
  const ept = { bounds: [x0, y0, 0, x0 + 200_000, y0 + 200_000, 200_000] };
  const fake = (empty: string) =>
    (async (url: string) => {
      const n = url.includes(empty) ? 0 : 10;
      const body = url.endsWith("ept.json") ? ept : { "0-0-0-0": 100, "1-0-0-0": 50, "4-0-0-0": n, "4-5-5-0": 10 };
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
  it("skips a flight whose own index has no points over the pin", async () => {
    const f = await findFlight(rows, { lat: 38.5, lon: -106 }, fake("NEW_2020"));
    expect(f?.name).toBe("OLD_2010");
  });
  it("returns null where no box holds the pin", async () => {
    expect(await findFlight(rows, { lat: 45, lon: -100 }, fake("none"))).toBeNull();
  });
});
