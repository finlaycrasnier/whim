// Duplicate activities. The collector merges a copy into a kept activity: activities.merged_into_id on the copy names
// the kept one, always in one step. It copies the sessions to the kept activity and never changes a person's rows,
// so those still name the copy. Every read of a person's rows goes through these, and so treats them as rows on the
// kept activity. Each is a seek by primary or unique key.

// The kept activity's id for an activity id (SQL text), as SQL.
export const keptId = (id) => `(SELECT coalesce(k.merged_into_id, k.id) FROM activities k WHERE k.id = ${id})`;

// The same for a public id.
export const keptByPublicId = (publicId) => `(SELECT coalesce(k.merged_into_id, k.id) FROM activities k WHERE k.public_id = ${publicId})`;

// The session of the kept activity (SQL for its id) at the time of a stored session, as SQL that gives a session id:
// the stored one itself when nothing was merged, or when the kept activity has none at that time.
export const keptSessionId = (sessionId, activityId) => `coalesce((SELECT t.id FROM sessions o
    JOIN sessions t ON t.activity_id = ${activityId} AND t.starts_at IS o.starts_at AND t.start_on IS o.start_on AND t.for_group = o.for_group
    WHERE o.id = ${sessionId}), ${sessionId})`;
