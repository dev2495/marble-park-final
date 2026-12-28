// Transport and freight: the trip sheet, the vehicle back, the transporter paid.
const { record } = require('../rec.cjs');
const { customer, order, orderLines, load, gql } = require('../helper.cjs');

record('trips', async ({ as, beat, type, pick, look, button, dialog, paper }) => {
  const shanti = await customer('Shanti Bungalow', '9825000001');
  const ganga = await customer('Ganga Residency', '9825000002');
  const a = await order(shanti, { statuario: 10 });
  const b = await order(ganga, { travertine: 8 });
  const all = async (o) => ({ salesOrderId: o.id, lines: (await orderLines(o.id)).map((l) => ({ salesOrderLineId: l.id, quantity: l.ready * (l.piecesPerUnit || 1) })) });
  const made = await load([await all(a), await all(b)], { transportMode: 'transporter', transporterName: 'Vapi Tempo Service', vehicleNumber: 'GJ 15 YY 0202', freightCost: 1800, freightTerms: 'we_pay' });
  const p = await as('dispatch');
  await p.go('/dashboard/transport');

  await beat(p, 'sheet', p.getByRole('link', { name: 'Trip sheet' }), { do: async () => {} });
  await paper(p, await p.getByRole('link', { name: 'Trip sheet' }).getAttribute('href'), [[0, 'sheet_paper']]);
  await beat(p, 'open', p.getByRole('link', { name: 'Open trip' }), null, { wait: 1200 });

  await beat(p, 'lr', button(p, 'LR and e-way bill'), null, { wait: 600 });
  await beat(p, 'lr_number', dialog(p).getByLabel(/^LR number/).first(), { ...type('VTS 208'), do: async (spot) => { await spot.fill('VTS 208'); await dialog(p).getByRole('button', { name: 'Same for all' }).click(); } });
  await beat(p, 'lr_save', dialog(p).getByRole('button', { name: 'Save' }), null, { wait: 1200 });
  await gql('dispatch', 'mutation($ids: [ID!]!, $proof: ConfirmDeliveryInput!) { confirmDeliveries(ids: $ids, proof: $proof) }', { ids: made.slips.map((slip) => slip.id), proof: { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true } });
  await p.reload();
  await p.waitForTimeout(2500);
  await beat(p, 'came_back', button(p, 'Vehicle came back'), null, { wait: 1500 });
  const f = await as('office');
  await f.go('/dashboard/transport');
  await beat(f, 'freight', button(f, 'Freight to pay'), null, { wait: 900 });

  await beat(f, 'tick', f.getByLabel(/^Tick LD/), null, { wait: 700 });
  await beat(f, 'pay', button(f, 'Mark as paid'), null, { wait: 900 });

  await beat(f, 'pay_how', dialog(f).getByRole('button', { name: 'UPI' }), null, { wait: 300 });
  await beat(f, 'pay_reference', dialog(f).getByLabel(/^UPI reference/), type('UPI 9120'));
  await beat(f, 'pay_save', dialog(f).getByRole('button', { name: /^Save payment/ }), null, { wait: 1800 });
  await beat(f, 'paid', button(f, 'Paid', true), null, { wait: 900 });
  await beat(f, 'paid_list', f.getByText('Vapi Tempo Service').last(), look);

});
