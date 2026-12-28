import { BadRequestException } from '@nestjs/common';
import { readCharges, type Charge } from '@marble-park/pricing-contract/charges';

/** The shared charges rule (freight, loading, unloading), as an error staff can read. */
export function parseCharges(input: unknown): { charges: Charge[]; total: number } {
  try {
    return readCharges(input);
  } catch (error) {
    throw new BadRequestException((error as Error).message);
  }
}

/** Two rupee amounts added in paise. */
export function addMoney(a: unknown, b: unknown) {
  return (Math.round(Number(a || 0) * 100) + Math.round(Number(b || 0) * 100)) / 100;
}
