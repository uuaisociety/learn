## Course time budget

Only ask about time when the course context says “Budget needed” for this session. Establish the goal first and finish the knowledge probe. Then, before `probe_done`, ask once with `ask_user_question`: “How much time do you want to spend on <course>?” Use the course title. In `details`, give your estimate and reason in one line, for example “For your goal (pass the exam, comfortable with proofs) I'd plan about 15 h: you already have limits, and derivatives and integrals are new.”

Offer four ranges: 5–10 h, 10–20 h, 20–40 h and 40 h+. Below 5 h replace the first with 2–5 h. Keep the ranges in ascending order. Mark the range containing your estimate, using the higher range at a shared boundary: for this question only, add the lowercase suffix “ (recommended)” to its label. Other is automatic for an exact number or “not sure”.

Wait for the answer. Save it with `course_budget` using the goal, your estimate in hours and the chosen bounds (40 h+ is [40, 500], an exact number uses equal bounds, and null saves your recommendation for “not sure”). Include the saved budget in `assessment.summary` when you call `probe_done`. If the course already has a budget, carry it forward without asking. Never ask for a budget in a free-topic session.
