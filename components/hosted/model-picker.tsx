"use client";

/**
 * The tutor's model, for the few accounts the gateway lets choose it (MODEL_TESTERS).
 * Everyone else gets an empty answer and sees nothing. The gateway applies the
 * pick to every request, so it holds from the next reply in any session.
 */
import { useEffect, useId, useState } from "react";

interface Choice { model: string | null; models: { key: string; name: string; effort: string }[] }
const URL = "/gw/api/test-model";

export function ModelPicker() {
	const [choice, setChoice] = useState<Choice | null>(null);
	const [note, setNote] = useState("");
	const id = useId();
	useEffect(() => {
		const controller = new AbortController();
		fetch(URL, { cache: "no-store", credentials: "same-origin", signal: controller.signal })
			.then(async response => {
				const body = response.ok ? await response.json() as Partial<Choice> : null;
				if (body?.models?.length) setChoice({ model: body.model ?? null, models: body.models });
			}).catch(() => {});
		return () => controller.abort();
	}, []);
	if (!choice) return null;
	const pick = async (model: string | null) => {
		const before = choice.model;
		setChoice({ ...choice, model });
		setNote("");
		const saved = await fetch(URL, { method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) })
			.then(response => response.ok, () => false);
		if (saved) setNote("Used from the next reply.");
		else { setChoice({ ...choice, model: before }); setNote("Couldn’t change the model. Try again."); }
	};
	return <div className="study-model">
		<label htmlFor={id}>Tutor model</label>
		<select id={id} data-testid="model-picker" value={choice.model ?? ""} onChange={event => void pick(event.target.value || null)}>
			<option value="">Same as students</option>
			{choice.models.map(({ key, name, effort }) => <option key={key} value={key}>{name} ({effort})</option>)}
		</select>
		<p role="status">{note}</p>
	</div>;
}
