// Called on the initial crop-selection turn, alongside the ordinary question.
// Only trusted host configuration may supply okraApiUrl and climate evidence.
// The optional offer is separate from the objective's confirmation replies.
async function offerRequest({
  signal, okraApiUrl, accessToken, turnId, correlationId, fetch: send = fetch
}, suffix) {
  if (signal?.aborted || !accessToken || !turnId || !okraApiUrl || !correlationId) return null;

  try {
    const url = new URL(okraApiUrl);
    if (url.protocol !== 'https:') return null;
    url.pathname = url.pathname.replace(/\/$/, '') + '/me/first-garden/seed-offer' + suffix;
    const response = await send(url, {
      method: 'PUT',
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(3000), ...(signal ? [signal] : [])]),
      headers: {
        authorization: 'Bearer ' + accessToken,
        'idempotency-key': turnId,
        'x-correlation-id': correlationId
      }
    });
    if (!response.ok) return null;
    const { decision } = await response.json();
    return signal?.aborted ? null : decision;
  } catch {
    // Optional lookup failures must never interrupt the grower's own plan.
    return null;
  }
}

export async function acknowledgeSeedOffer(context) {
  return (await offerRequest(context, '/presented')) === 'hidden';
}

export async function firstGardenSeedOffer(context) {
  const { step, climate } = context;
  if (step?.objective?.id !== 'choose-crop' || climate?.noWindowEvenWithIndoorStart === true) return null;
  const decision = await offerRequest(context, '');
  if (decision === 'requested') {
    return { message: 'You already have an Okra Project seed request on file.', replies: [] };
  }
  if (decision !== 'offer') return null;

  const season = climate?.tooLateThisSeason === true ? ' next growing season' : '';
  return {
    message: 'Would you like to try Clemson Spineless okra' + season +
      '? The Okra Project offers free seeds by mail in the US and Canada. The request page shows current availability.',
    replies: [
      { label: 'Request free seeds', action: 'open_seed_request', path: '/okra/free-okra-seeds' },
      { label: 'Already requested', action: 'dismiss_seed_offer' },
      { label: 'No thanks', action: 'dismiss_seed_offer' }
    ]
  };
}
