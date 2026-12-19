import { randomUUID } from "node:crypto";
import mongoose, { Types } from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PhysicalUnitModel } from "../models/physical-unit.model.js";
import { ProductModel } from "../models/product.model.js";
import { StockMovementModel } from "../models/stock-movement.model.js";
import { withMongoTransaction } from "../utils/mongo-transaction.js";
import { InventoryOperationsService } from "./inventory-operations.service.js";
import type { OperationsContext } from "./operations-context.js";
import { reserveInventory } from "./order.service.js";

const admin: OperationsContext = {
  actor: {
    id: new Types.ObjectId().toString(),
    kind: "admin",
    name: "Stock test administrator",
    permissions: [],
  },
  correlationId: randomUUID(),
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGODB_URI!);
});

afterAll(async () => {
  await mongoose.disconnect();
});

const makeProduct = (stock: number, unitTracked: boolean) => {
  const key = randomUUID();
  return ProductModel.create({
    title: `Stock update test ${key}`,
    slug: `admin-stock-${key}`,
    description: "Inventory integration fixture",
    richDescription: "Inventory integration fixture",
    category: new Types.ObjectId(),
    basePrice: 1000,
    variants: [{ sku: key, size: "M", color: "Navy", colorHex: "#1E2C49", stock, unitTracked, price: 1000 }],
  });
};

const edit = (product: Awaited<ReturnType<typeof makeProduct>>, stock: number) => ({
  product: product.id,
  variant: product.variants[0]._id.toString(),
  expectedStock: product.variants[0].stock,
  expectedRevision: product.variants[0].stockRevision ?? 0,
  stock,
});

describe("administrator stock edits", () => {
  it("moves available stock into an unused variant in one transaction and safely accepts a retry", async () => {
    const source = await makeProduct(9, false);
    const target = await makeProduct(0, true);
    const changes = [edit(source, 0), edit(target, 9)];

    await expect(InventoryOperationsService.setAdminStock(admin, { changes })).resolves.toEqual({ updated: 2 });
    await expect(InventoryOperationsService.setAdminStock(admin, { changes })).resolves.toEqual({ updated: 0 });
    expect((await ProductModel.findById(source.id))?.variants[0].stock).toBe(0);
    expect((await ProductModel.findById(target.id))?.variants[0]).toMatchObject({
      stock: 9,
      stockRevision: 1,
      unitTracked: false,
    });
    const entries = await StockMovementModel.find({ product: { $in: [source.id, target.id] } });
    expect(entries.map(entry => entry.delta).sort((left, right) => left - right)).toEqual([-9, 9]);
    expect(entries[0].reference).toBe(entries[1].reference);

    await withMongoTransaction(async session => {
      await reserveInventory([{
        product: target.id,
        variant: target.variants[0]._id,
        sku: target.variants[0].sku,
        quantity: 1,
        price: 1000,
      }], session);
      return true;
    });
    expect((await ProductModel.findById(target.id))?.variants[0].stock).toBe(8);
  });

  it("leaves the full batch unchanged if a SKU already has physical units", async () => {
    const source = await makeProduct(10, false);
    const target = await makeProduct(0, true);
    await PhysicalUnitModel.create({
      unitId: randomUUID(),
      code: randomUUID(),
      product: target.id,
      variant: target.variants[0]._id,
      sku: target.variants[0].sku,
      receipt: randomUUID(),
      location: "TEST",
    });

    await expect(InventoryOperationsService.setAdminStock(admin, { changes: [edit(source, 0), edit(target, 10)] }))
      .rejects.toThrow("already has individual warehouse records");
    expect((await ProductModel.findById(source.id))?.variants[0].stock).toBe(10);
    expect((await ProductModel.findById(target.id))?.variants[0]).toMatchObject({ stock: 0, unitTracked: true });
  });

  it("rejects stale stock snapshots", async () => {
    const product = await makeProduct(9, false);
    await InventoryOperationsService.setAdminStock(admin, { changes: [edit(product, 8)] });
    await expect(InventoryOperationsService.setAdminStock(admin, { changes: [edit(product, 10)] }))
      .rejects.toThrow("Stock changed");
    expect((await ProductModel.findById(product.id))?.variants[0].stock).toBe(8);
  });
});
