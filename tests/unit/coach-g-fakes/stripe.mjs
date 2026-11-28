// Stand-in for `npm:stripe` when coach-g runs under Node. The only call
// coach-g makes is subscriptions.retrieve, through verifyPremium.
export default class Stripe {
  constructor(_secretKey) {
    this.subscriptions = {
      async retrieve(id) {
        const state = globalThis.__coachG.state;
        state.trace.push(['stripe.subscriptions.retrieve', id]);
        return state.subscription(id);
      },
    };
  }
}
