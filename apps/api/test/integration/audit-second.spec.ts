import { Harness, Session, stamp } from '../harness';
import { createUser, loginAs } from '../money-support';
import { cancelChallan, expectStockBooksAgree, failDelivery } from '../stock-helpers';
import { releaseReservedLotsTx } from '../../src/modules/common/lot-allocation';
import { applyLotStockPostingTx } from '../../src/modules/common/lot-stock-posting';

const SAVE = `mutation($input: CustomerBillingProfileInput!) { saveCustomerBillingProfile(input: $input) }`;
const ARCHIVE = `mutation($id: ID!) { archiveCustomerBillingProfile(id: $id) }`;

/** Findings of the second outside audit, 29 December 2026. */
describe('second audit', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });
  const message = (result: any) => result.errors?.[0]?.message || '';
  const person = async (role: string) => { const user = await createUser(h, admin, role); return { user, s: await loginAs(h, user.email, user.password) }; };

  it('a password change keeps this device signed in and signs the others out', async () => {
    const { user, s } = await person('sales'); const other = await loginAs(h, user.email, user.password);
    await s.gql(`mutation($input: ChangeMyPasswordInput!) { changeMyPassword(input: $input) { ok } }`, { input: { currentPassword: user.password, newPassword: `New-${stamp()}-password!` } });
    expect((await s.gqlRaw(`{ me { id } }`)).data?.me?.id).toBe(user.id);
    expect(message(await other.gqlRaw(`{ me { id } }`))).toMatch(/expired/i);
  });

  it('billing names: anyone quoting adds one, only the customer\'s owner and managers change one', async () => {
    const w = await h.world(admin, { stock: 1 }); const { s } = await person('sales'); const customerId = w.customer.id;
    const added = await s.gqlRaw(SAVE, { input: { customerId, name: 'Added While Quoting', state: 'Gujarat' } });
    expect(added.errors).toBeUndefined();
    const id = added.data.saveCustomerBillingProfile.id;
    for (const refused of [
      await s.gqlRaw(SAVE, { input: { id, customerId, name: 'Changed' } }),
      await s.gqlRaw(SAVE, { input: { customerId, name: 'New Default', isDefault: true } }),
      await s.gqlRaw(ARCHIVE, { id }),
    ]) expect(message(refused)).toMatch(/belongs to a colleague/);
    const list = `query($c: ID!) { customerBillingProfiles(customerId: $c) }`;
    expect((await s.gql(list, { c: customerId })).customerBillingProfiles).toEqual([expect.objectContaining({ name: 'Added While Quoting', canEdit: false })]);
    expect((await admin.gql(list, { c: customerId })).customerBillingProfiles[0].canEdit).toBe(true);
    expect((await admin.gqlRaw(SAVE, { input: { id, customerId, name: 'Put Right', isDefault: true } })).errors).toBeUndefined();
    expect((await admin.gqlRaw(ARCHIVE, { id })).errors).toBeUndefined();
  });

  it('a hold freed, held again and freed once more gives the stock back each time', async () => {
    const w = await h.world(admin, { stock: 10 }); const order = await w.directOrder({ qty: 4, paymentMode: 'credit' });
    for (let round = 0; round < 2; round += 1) {
      const { challan } = await w.ship(order.id);
      await failDelivery(admin, challan.id); await cancelChallan(admin, challan.id);
    }
    // The same hold, freed and marked held again, as the old key could not tell apart.
    const reservation = await h.prisma.reservation.findFirstOrThrow({ where: { salesOrderId: order.id, status: 'reserved' } });
    const free = () => h.prisma.$transaction((tx) => releaseReservedLotsTx(tx, { reservation, reason: 'test', actorUserId: admin.userId } as any));
    const held = await h.prisma.lotReservation.findMany({ where: { reservationId: reservation.id, status: 'reserved' } });
    const lots = () => h.prisma.inventoryLotBalance.aggregate({ where: { lotId: held[0].lotId }, _sum: { reserved: true } }).then((row) => Number(row._sum.reserved));
    const holdAgain = () => h.prisma.$transaction(async (tx: any) => {
      for (const row of held) {
        await tx.lotReservation.update({ where: { id: row.id }, data: { status: 'reserved', releasedAt: null } });
        await applyLotStockPostingTx(tx, {
          productId: w.product.id, lotId: row.lotId, locationId: row.locationId, idempotencyKey: `hold-again:${row.id}:${stamp()}`, type: 'reserve', direction: 'reserve',
          quantity: Number(row.quantity), reservedDelta: Number(row.quantity), reason: 'test', createdBy: admin.userId, referenceType: 'Reservation', referenceId: reservation.id, requireAvailable: true,
        } as any);
      }
    });
    expect(await lots()).toBe(4);
    await free(); expect(await lots()).toBe(0);
    await holdAgain();
    await free(); expect(await lots()).toBe(0);
    await holdAgain();
    // Two people at the same moment: one frees it, the other is refused.
    const both = await Promise.allSettled([free(), free()]);
    expect(both.filter((row) => row.status === 'fulfilled')).toHaveLength(1); expect(await lots()).toBe(0);
    await holdAgain();
    await w.cancelOrder(order.id);
    expect(await w.balance()).toMatchObject({ onHand: 10, reserved: 0, available: 10 });
    await expectStockBooksAgree(h, w.product.id);
  });

  it('the pricing right alone does not show buying cost', async () => {
    const w = await h.world(admin, { stock: 5, unitCost: 77 }); const { user } = await person('sales_manager');
    await h.prisma.user.update({ where: { id: user.id }, data: { permissionOverrides: { 'pricing.manage': true } } });
    const s = await loginAs(h, user.email, user.password);
    const page = `query($q: String) { productPricingReadinessPage(search: $q, status: "all", includeCost: true) }`;
    const mine = (await s.gql(page, { q: w.product.sku })).productPricingReadinessPage.rows;
    expect(mine).toHaveLength(1); expect(mine[0].cost).toBeNull();
    expect((await admin.gql(page, { q: w.product.sku })).productPricingReadinessPage.rows[0].cost.weightedUnitCost).toBe(77);
  });

  it('a new tile is stocked in the unit it is priced in', async () => {
    const mark = stamp();
    const made = (await admin.gql(`mutation($input: CreateProductInput!) { createProduct(input: $input) { id } }`, { input: {
      sku: `A2-${mark}`, internalCode: `A2-${mark}`, name: `Tile ${mark}`, category: 'Tiles', brand: 'Harness', finish: 'Glossy', unit: 'PC', purchaseUom: 'BOX', salesUom: 'BOX', piecesPerPack: 4, coveragePerPack: 16, defaultMrpInclusive: 100, priceRateBasis: 'AREA', priceUom: 'SQFT', taxClass: 'GST_18',
    } })).createProduct;
    expect(await h.prisma.product.findUniqueOrThrow({ where: { id: made.id } })).toMatchObject({ unit: 'BOX', purchaseUom: 'BOX' });
  });
});
