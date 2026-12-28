// Returns: two boxes come back for a credit note, and broken goods go back to the supplier.
const { record } = require('../rec.cjs');
const { customer, order, orderLines, load, gql, run, key } = require('../helper.cjs');

record('back', async ({ as, beat, type, pick, look, button, dialog, paper }) => {
  const shanti = await customer('Shanti Bungalow', '9825000001');
  const a = await order(shanti, { statuario: 10 });
  const made = await load([{ salesOrderId: a.id, lines: (await orderLines(a.id)).map((l) => ({ salesOrderLineId: l.id, quantity: l.ready * (l.piecesPerUnit || 1) })) }]);
  const p = await as('dispatch');

  await gql('dispatch', 'mutation($ids: [ID!]!, $proof: ConfirmDeliveryInput!) { confirmDeliveries(ids: $ids, proof: $proof) }', { ids: made.slips.map((slip) => slip.id), proof: { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true } });
  await run('owner', 'issueSalesInvoice', { salesOrderId: a.id, idempotencyKey: key() });
  await p.go('/dashboard/returns');
  await beat(p, 'line', button(p, /Statuario|STAT/), null, { wait: 900 });

  await beat(p, 'qty', p.getByLabel(/^Quantity/), type(4));
  await beat(p, 'state', p.getByLabel(/^Inspection outcome/), pick('Return to available stock'), { wait: 300 });
  await beat(p, 'credit', p.getByLabel(/^Financial action/), pick('Store credit'), { wait: 500 });
  await beat(p, 'amount', p.getByLabel(/^Amount/), type(4316));
  await beat(p, 'why', p.getByLabel('Extra quantity left over'), null, { wait: 300 });
  await beat(p, 'post', button(p, 'Post received return'), null, { wait: 2000 });

  await beat(p, 'done', p.getByText('RT/2026/0001').first(), look);
  // Broken goods from a supplier go back for new ones.
  await order(shanti, { calacatta: 16 });
  const need = (await gql('inventory', '{ purchaseDemandPage }')).items[0];
  const po = await run('inventory', 'createPurchaseOrder', { vendorName: 'Morbi Tile House', demandIds: [need.id] });
  const main = (await gql('owner', '{ stockLocations }')).find((row) => row.code === 'MAIN');
  await run('inventory', 'receivePurchaseOrder', { purchaseOrderId: po.id, locationId: main.id, idempotencyKey: key(), lines: JSON.stringify([{ purchaseOrderLineId: po.lines[0].id, receivedQuantity: 24, enteredUnitCost: 1650, rateUom: 'BOX', shade: 'C7', damagedQuantity: 4, damageReason: 'Broken in transit' }]) });
  const v = await as('inventory');
  await v.go('/dashboard/supplier-returns');
  await beat(v, 'send_back', button(v, 'Send goods back'), null, { wait: 900 });

  await beat(v, 'pick_batch', dialog(v).locator('label', { hasText: 'Calacatta White' }), null, { wait: 500 });
  await beat(v, 'reason', dialog(v).locator('label', { hasText: 'Broken on arrival' }), null, { wait: 300 });
  await beat(v, 'aside', dialog(v).getByRole('button', { name: /^Set aside/ }), null, { wait: 1800 });
  await beat(v, 'aside_done', v.getByText('Set aside').first(), look);

  await beat(v, 'gone', button(v, /^Send 4 pc to/), null, { wait: 1500 });
  await beat(v, 'got_shade', v.getByLabel(/^Shade/), type('C7'));
  await beat(v, 'got', button(v, 'Receive the new goods'), null, { wait: 1800 });
  await beat(v, 'settled', button(v, /^\d+ Settled|Settled/), look);
});
