// Every line Whim hands to Muse for a question after connect, in one place, so the wording can change without
// touching any logic (design, "Questions after connect" under "Onboarding"). Muse asks each question in its own
// words. A {name} in braces is filled from the pick:
//   {min_age}       the activity's minimum age
//   {group}         the one group a session is open to, as the record names it (for example "women")
//   {access_issue}  what limits access at the venue
//   {company_shape} how the activity is done with others
// stored is the one line for an answer that leaves the pick standing, and for a question the person skipped.
// stored_for_pick is the same for the company question, which belongs to one pick.
// access_issue and company_shape are the fixed fills: the records hold no short typed text for them.
// Approved by Finlay on 12 December 2026. The two stored lines are a fallback: while the Worker has Skip's picture,
// Muse sends the picture alone (Finlay, 12 December 2026).
export const QUESTION_WORDING = Object.freeze({
  age: "This one's for people aged {min_age} or over. How old are you?",
  gender: 'This session is just for {group}. How do you describe your gender?',
  access_needs: 'Heads up: this venue has {access_issue}. Do you have any access needs I should know about?',
  drinks: "This one's built around drinks. Do you drink?",
  company: "This one's done in {company_shape}. Do you have someone to bring?",
  access_issue: 'no step-free access',
  company_shape: 'pairs or a group',
  stored: 'Noted. I will not ask again.',
  stored_for_pick: 'Noted. The pick stands.',
});
