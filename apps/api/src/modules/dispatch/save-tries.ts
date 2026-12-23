/**
 * How often a dispatch or trip save is tried again when another save finished first. Loads, slips and payments
 * take their numbers from shared counters, so of several saves at one moment only one gets through each time.
 * Eight tries let that many people save together; goods someone else really took are still refused by the checks.
 */
export const SAVE_TRIES = 8;
