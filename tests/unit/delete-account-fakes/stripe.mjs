// Stand-in for `npm:stripe` when delete-account runs under Node
// (tests/unit/reauth.test.ts). Cancelling always succeeds and is recorded.
//
// tests/unit/audit-edge-2026-12-10.test.ts runs create-checkout on it too,
// from an optional `stripe` field on the state: { customers, subscriptions,
// prices, sessions, failExpire }. Customers are { id, email, deleted? },
// subscriptions are { id, customer, status }, Checkout sessions are
// { id, customer, status }. Left unset, there are none.
//
// tests/unit/premium-billing.test.ts runs the billing function on it, with
// three more optional fields on that `stripe` object:
//   retrieveError  thrown by subscriptions.retrieve (a 429, a 404)
//   portalError    thrown by billingPortal.sessions.create
//   (subscriptions) retrieve answers with the listed subscription of that id
// Left unset, retrieve answers `canceled` as before (delete-account's check).
const state = () => globalThis.__deleteAccount;
const data = () => state().stripe ?? {};
const missing = (what) => Object.assign(new Error(`No such ${what}`), { code: 'resource_missing' });
let created = 0;

export default class Stripe {
  constructor(_secretKey) {
    this.subscriptions = {
      async cancel(id) {
        globalThis.__deleteAccount.trace.push(['stripe.subscriptions.cancel', id]);
        return { id, status: 'canceled' };
      },
      async retrieve(id) {
        globalThis.__deleteAccount.trace.push(['stripe.subscriptions.retrieve', id]);
        if (data().retrieveError) throw data().retrieveError;
        const listed = (data().subscriptions ?? []).find((s) => s.id === id);
        return listed ? { ...listed } : { id, status: 'canceled' };
      },
      // Like Stripe without a status filter: every subscription that is not cancelled.
      async list(params) {
        state().trace.push(['stripe.subscriptions.list', params.customer]);
        const all = (data().subscriptions ?? []).filter((s) => s.customer === params.customer && s.status !== 'canceled');
        return { data: all.slice(0, params.limit ?? 10), has_more: false };
      },
    };
    this.customers = {
      async retrieve(id) {
        state().trace.push(['stripe.customers.retrieve', id]);
        const customer = (data().customers ?? []).find((c) => c.id === id);
        if (!customer) throw missing('customer');
        return customer.deleted ? { id, deleted: true } : customer;
      },
      // Stripe's email filter is exact, and deleted customers are not listed.
      async list(params) {
        state().trace.push(['stripe.customers.list', params.email]);
        const all = (data().customers ?? []).filter((c) => c.email === params.email && !c.deleted);
        return { data: all.slice(0, params.limit ?? 10), has_more: false };
      },
      async create(params, options) {
        const customer = { id: `cus_created_${++created}`, email: params.email, metadata: params.metadata };
        state().trace.push(['stripe.customers.create', params, ...(options ? [options] : [])]);
        if (state().stripe) (state().stripe.customers ??= []).push(customer);
        return customer;
      },
    };
    this.prices = {
      async list(params) {
        state().trace.push(['stripe.prices.list', params]);
        return { data: data().prices ?? [], has_more: false };
      },
    };
    this.billingPortal = {
      sessions: {
        // Like Stripe: no `configuration` means the account's default one.
        async create(params) {
          state().trace.push(['stripe.billingPortal.sessions.create', params]);
          if (data().portalError) throw data().portalError;
          return { id: 'bps_test_1', url: 'https://billing.stripe.com/p/session/test_1' };
        },
      },
    };
    this.checkout = {
      sessions: {
        async create(params) {
          state().trace.push(['stripe.checkout.sessions.create', params]);
          return { id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' };
        },
        async list(params) {
          state().trace.push(['stripe.checkout.sessions.list', params.customer, params.status]);
          const all = (data().sessions ?? []).filter((s) => s.customer === params.customer && (!params.status || s.status === params.status));
          return { data: all.slice(0, params.limit ?? 10), has_more: false };
        },
        // Fails like Stripe when `failExpire` is set (a network error, or a session paid a moment ago).
        async expire(id) {
          state().trace.push(['stripe.checkout.sessions.expire', id]);
          if (data().failExpire) throw Object.assign(new Error('Only Checkout Sessions with a status of open can be expired'), { code: 'checkout_session_not_open' });
          const session = (data().sessions ?? []).find((s) => s.id === id);
          if (!session) throw missing('checkout session');
          session.status = 'expired';
          return session;
        },
      },
    };
  }
}
