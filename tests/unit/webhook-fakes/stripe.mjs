// Stand-in for `npm:stripe` when stripe-webhook runs under Node
// (tests/unit/stripe-webhook.test.ts). Signature checking is reduced to one
// fixed header value: the real check is Stripe's code, not ours, and what is
// tested here is what the function does once an event is accepted or refused.
export const VALID_SIGNATURE = 't=1,v1=valid-signature';

export default class Stripe {
  constructor(_secretKey) {
    this.webhooks = {
      async constructEventAsync(body, signature, _secret) {
        if (signature !== VALID_SIGNATURE) {
          throw new Error('No signatures found matching the expected signature for payload');
        }
        return JSON.parse(body);
      },
    };
  }
}
