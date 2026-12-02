/** The product's name as people read it, in one place. */
export const PRODUCT_NAME = 'Project: GT3';

/** The word before the position plate, and what the plate holds. */
export const WORDMARK = { lead: 'Project', plate: 'GT3' } as const;

/** Senders of radio messages no seat posted. */
export const SENDER_LABEL: Record<string, string> = {
  race_control: 'Race control',
};

/** A page title: "Garage, Project: GT3". */
export const pageTitle = (what?: string): string =>
  what ? `${what}, ${PRODUCT_NAME}` : PRODUCT_NAME;
