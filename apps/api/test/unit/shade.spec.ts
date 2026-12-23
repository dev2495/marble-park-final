import { cleanShade, compareShades, shadeText } from '../../src/modules/common/shade';

describe('shade rule', () => {
  it('reads the same shade however it was typed', () => {
    expect(cleanShade('  sh  12a ')).toBe('SH 12A');
    expect(cleanShade('   ')).toBeNull();
    expect(compareShades([{ shade: 'a1' }, { shade: ' A1' }])).toEqual({ shades: ['A1'], mixed: false, unsure: false });
  });
  it('is mixed only when two written shades differ', () => {
    expect(compareShades([{ shade: 'B' }, { shade: 'A' }, { shade: null }])).toEqual({ shades: ['A', 'B'], mixed: true, unsure: false });
    expect(compareShades([{ shade: 'A' }, { shade: null }])).toEqual({ shades: ['A'], mixed: false, unsure: true });
    expect(compareShades([{ shade: null }, { shadeNotMarked: true }])).toEqual({ shades: [], mixed: false, unsure: false });
  });
  it('says plainly what is known', () => {
    expect([shadeText({ shade: '12' }), shadeText({ shadeNotMarked: true }), shadeText(null)]).toEqual(['Shade 12', 'No shade on the box', 'Shade not written']);
  });
});
