import { Icon } from "./Icon";
import type { Model, Prefs } from "./types";

export const languages: Record<string, string> = {
  auto: "자동 감지",
  ko: "한국어",
  en: "English",
  ja: "日本語",
  zh: "中文",
  de: "Deutsch",
  fr: "Français",
  es: "Español",
};

type Props = {
  models: Model[];
  automatic?: string | null;
  model: string;
  lang: string;
  update: (values: Partial<Prefs>) => void;
};

export function TranscriptionFields({ models, automatic, model, lang, update }: Props) {
  return (
    <div className="upload-options">
      <label>
        <span>
          <Icon name="model" size={15} /> 전사 모델
        </span>
        <select value={model} onChange={(e) => update({ model: e.target.value })}>
          <option value="auto">자동 추천{automatic && " · " + automatic}</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              Whisper {m.id}
              {m.installed ? "" : " · 설치 필요"}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>언어</span>
        <select value={lang} onChange={(e) => update({ lang: e.target.value })}>
          {Object.entries(languages).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
