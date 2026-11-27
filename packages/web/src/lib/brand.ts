/**
 * The product's name as people read it, in one place, so a rename touches one
 * line (the repository's mechanical rename takes care of identifiers). The
 * wordmark sets the short name in the position plate the broadcast puts on
 * every car; everything that says the name in words reads it from here.
 */
export const PRODUCT_NAME = 'Project: GT3';

/** The wordmark's two parts: the word before the plate, and what the plate holds. */
export const WORDMARK = { lead: 'Project', plate: 'GT3' } as const;

/**
 * Who a radio message is from when no seat posted it: the automatic sender.
 * The contract calls it `paddock` today and `race_control` after the rename;
 * both read as race control.
 */
export const SENDER_LABEL: Record<string, string> = {
  paddock: 'Race control',
  race_control: 'Race control',
};

/** A page title: "Garage, Project: GT3". */
export const pageTitle = (what?: string): string =>
  what ? `${what}, ${PRODUCT_NAME}` : PRODUCT_NAME;
