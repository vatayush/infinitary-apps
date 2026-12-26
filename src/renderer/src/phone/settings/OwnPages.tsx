import * as m from "@shared/i18n/messages.generated";
import { APP_STORE_PAGE, PRIVACY_POLICY_PAGE } from "@shared/sitePages";
import { useCrewGroupingShown } from "../../app/crewGroupingShown";
import { windowDefaultLanguage } from "../../app/language";
import { useShellStore } from "../../app/store";
import { changesOff, type ViewMac } from "../../devices/viewWords";
import { LanguageRow } from "../../settings/AppearanceTab";
import { ControllingTab } from "../../settings/ControllingTab";
import { HomeUpdateRow } from "../../settings/HomeUpdateRow";
import { ThemeTiles } from "../../settings/ThemeTiles";
import { Heading, Note, Segments } from "./parts";

/** Your computer: the one this browser reaches with its Leave, what a phone may do there, and its update. */
export function ComputerPage({ mac }: { mac: ViewMac }) {
  return (
    <>
      <div className="phone-window-part">
        <ControllingTab mac={mac} />
      </div>
      <div className="phone-group">
        {!changesOff(mac) && <Note>{m.phoneSettingsCapabilityFull({ computer: mac.name })}</Note>}
        <Note>{m.phoneSettingsConversationStays({ computer: mac.name })}</Note>
      </div>
      {mac.homeUpdates && (
        <div className="phone-window-part">
          <HomeUpdateRow mac={mac} checks={mac.homeUpdateChecks === true} />
        </div>
      )}
    </>
  );
}

/** This browser's own look, kept in it: the first mate's computer keeps its own. */
export function AppearancePage({ mac }: { mac: ViewMac }) {
  const crewGrouping = useShellStore((s) => s.crewGrouping);
  const setCrewGrouping = useShellStore((s) => s.setCrewGrouping);
  const error = useShellStore((s) => s.appearanceError);
  const grouping = useCrewGroupingShown();
  return (
    <>
      <Note>
        {m.settingsAppearanceOwnLook({
          place: m.phoneSettingsThisPhoneInline(),
          computer: mac.name,
        })}
      </Note>
      <section className="phone-group">
        <Heading title={m.phoneSettingsTheme()} />
        <ThemeTiles picksOnly />
      </section>
      <div className="phone-window-part">
        <LanguageRow computer={windowDefaultLanguage()} view />
      </div>
      {grouping && (
        <section className="phone-group">
          <Heading title={m.phoneSettingsCrewGrouping()} />
          <Segments
            name={m.phoneSettingsCrewGrouping()}
            id="crew-grouping"
            value={crewGrouping}
            choices={[
              { value: "computer", label: m.settingsAppearanceCrewGroupingComputer() },
              { value: "project", label: m.settingsAppearanceCrewGroupingProject() },
              { value: "none", label: m.settingsAppearanceCrewGroupingNone() },
            ]}
            onChoose={setCrewGrouping}
          />
        </section>
      )}
      {error && <Note tone="warn">{error.message}</Note>}
    </>
  );
}

export function AboutPage({ version }: { version: string | null }) {
  return (
    <>
      <div className="phone-heading">
        {/* i18n-exempt: the product's name */}
        <h3>Infinitary</h3>
        {version && <p className="phone-path">{m.phoneSettingsVersion({ version })}</p>}
      </div>
      <div className="phone-links">
        <a href={PRIVACY_POLICY_PAGE} target="_blank" rel="noopener noreferrer">
          {m.phoneSettingsPrivacy()}
        </a>
        <a href={APP_STORE_PAGE} target="_blank" rel="noopener noreferrer">
          {m.phoneSettingsAppStore()}
        </a>
      </div>
    </>
  );
}
