// Stand-in for `npm:stripe` when delete-account runs under Node
// (tests/unit/reauth.test.ts). Cancelling always succeeds and is recorded.
export default class Stripe {
  constructor(_secretKey) {
    this.subscriptions = {
      async cancel(id) {
        globalThis.__deleteAccount.trace.push(['stripe.subscriptions.cancel', id]);
        return { id, status: 'canceled' };
      },
      async retrieve(id) {
        globalThis.__deleteAccount.trace.push(['stripe.subscriptions.retrieve', id]);
        return { id, status: 'canceled' };
      },
    };
  }
}
