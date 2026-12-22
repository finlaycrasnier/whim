// The weather filter: no outdoor activity at a time when the agent said bad weather is forecast (design, "Conditions").
// The times come from the bad_weather input (inputs.js), in order and with no overlap. With none, every activity
// passes, and so does a visit at a time the agent did not list.
//
// Only an activity marked outdoors is tested. One marked both, and one with no mark, passes.

// The parts of a visit window outside the bad weather that are long enough for the visit.
function clearParts(o, badWeather, visitMs) {
  const out = [];
  const add = (visitStart, visitEnd) => {
    if (visitStart + visitMs <= visitEnd) out.push({ ...o, visitStart, visitEnd });
  };
  let from = o.visitStart;
  for (const bad of badWeather) {
    if (bad.startMs >= o.visitEnd) break;
    if (bad.endMs <= from) continue;
    add(from, bad.startMs);
    from = bad.endMs;
  }
  add(from, o.visitEnd);
  return out;
}

// Runs after fits_slot, on options with visit times. A session with a set start passes when no bad weather overlaps
// its visit. A window gives one option for each clear part that the visit fits in, so the start that matching chooses,
// the slot it stores and the send-by time all fall in clear weather. A venue that sets its session time gets no
// exemption, as it does for daylight: the venue chose the dark and did not choose the rain.
export function clearOfBadWeather(options, activity, badWeather, visitMs) {
  if (activity.setting !== 'outdoors' || badWeather.length === 0) return options;
  return options.flatMap((o) => {
    if (o.kind === 'fixed') return badWeather.some((b) => b.startMs < o.visitEnd && b.endMs > o.visitStart) ? [] : [o];
    return clearParts(o, badWeather, visitMs);
  });
}
