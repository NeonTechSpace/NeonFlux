import {
    isLinkHost,
    LINK_PLATFORM_NAMES,
    LINK_PLATFORMS,
    LINK_SOURCE_DOMAINS,
    type LinkPlatform,
} from "@neonflux/contracts/link-previews"
import { STRUCTURE_CHANNELS } from "@neonflux/contracts/common"
import { messageChannels } from "./catalog-options"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { idsValue } from "./configuration-values"
import { Fold, Plain, Posted, PowerForm, snapshotOf, Split } from "./form-parts"
import { FormInputError, type FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"

const examples: Record<LinkPlatform, string> = {
    x: "neonharbor/status/1",
    tiktok: "@neonharbor/video/1",
    instagram: "reel/neonharbor",
    reddit: "r/neonharbor/comments/1",
    bluesky: "profile/neonharbor/post/1",
}
const hostKey = (platform: LinkPlatform) => `${platform}Host`

/** Answers links that Fluxer shows without a preview. Every platform has its own switch, and its preview site sits in a fold */
export function LinkPreviewSettings(props: ConfigSectionProps<"links">) {
    const { data, jobs } = props.remote,
        { settings, defaults } = data
    const values: FormValues = { ignoredChannelIds: JSON.stringify(settings.ignoredChannelIds) }
    for (const platform of LINK_PLATFORMS) {
        const host = settings.hosts[platform]
        values[platform] = host !== null
        values[hostKey(platform)] = host === null || host === defaults[platform] ? "" : host
    }
    const hostOf = (form: FormValues, platform: LinkPlatform) => {
        if (!form[platform]) return null
        const host = String(form[hostKey(platform)]).trim().toLowerCase()
        if (host && !isLinkHost(host))
            throw new FormInputError(
                `Enter only the address of the preview site for ${LINK_PLATFORM_NAMES[platform]}, such as ${defaults[platform]}`,
            )
        return host || ("default" as const)
    }
    const labels = Object.fromEntries(
        LINK_PLATFORMS.flatMap((platform) => [
            [platform, `${LINK_PLATFORM_NAMES[platform]} links`],
            [hostKey(platform), `Preview site for ${LINK_PLATFORM_NAMES[platform]}`],
        ]),
    )
    return (
        <div className="role-section">
            <PowerForm<"links">
                section={props}
                title="Link previews"
                on={settings.enabled}
                operation={(enabled) => ({ type: "settings", patch: { enabled } })}
            />
            <Plain>
                <ConfigForm<"links">
                    queue={props.queue}
                    connected={props.connected}
                    jobs={jobs}
                    embedded
                    title="Links to answer"
                    description=""
                    fieldLabels={{ ...labels, ignoredChannelIds: "Channels to leave alone" }}
                    fieldWords={Object.fromEntries(
                        LINK_PLATFORMS.map((platform) => [hostKey(platform), { "": defaults[platform] }]),
                    )}
                    snapshot={{ ...snapshotOf(props.remote), values }}
                    operation={(form, meta) => {
                        const hosts = Object.fromEntries(
                            LINK_PLATFORMS.filter(
                                (platform) => meta.dirtyKeys.has(platform) || meta.dirtyKeys.has(hostKey(platform)),
                            ).map((platform) => [platform, hostOf(form, platform)]),
                        )
                        return {
                            type: "settings",
                            patch: {
                                ...(Object.keys(hosts).length ? { hosts } : {}),
                                ...(meta.dirtyKeys.has("ignoredChannelIds")
                                    ? {
                                          ignoredChannelIds: idsValue(
                                              form.ignoredChannelIds,
                                              STRUCTURE_CHANNELS,
                                              "channels to leave alone",
                                          ),
                                      }
                                    : {}),
                            },
                        }
                    }}
                    fields={(form, edit, disabled) => {
                        const shown = LINK_PLATFORMS.find((platform) => form[platform]) ?? "x"
                        const host = String(form[hostKey(shown)]).trim() || defaults[shown]
                        return (
                            <Split
                                preview={
                                    <div className="exchange">
                                        <Posted
                                            channel="general"
                                            author="Rin"
                                            message={{
                                                content: `https://${LINK_SOURCE_DOMAINS[shown][0]}/${examples[shown]}`,
                                            }}
                                        />
                                        <Posted
                                            channel="general"
                                            message={{
                                                content: `https://${host}/${examples[shown]}`,
                                                embed: {
                                                    title: "Neon Harbor (@neonharbor)",
                                                    description: "Movie night starts at eight. Bring popcorn",
                                                },
                                            }}
                                        />
                                    </div>
                                }
                            >
                                <fieldset className="switch-list">
                                    <legend>Links from</legend>
                                    {LINK_PLATFORMS.map((platform) => (
                                        <label key={platform}>
                                            <input
                                                type="checkbox"
                                                checked={Boolean(form[platform])}
                                                disabled={disabled}
                                                onChange={(event) => edit(platform, event.target.checked)}
                                            />
                                            {LINK_PLATFORM_NAMES[platform]}
                                        </label>
                                    ))}
                                </fieldset>
                                <SearchPicker
                                    catalog
                                    multiple
                                    label="Channels to leave alone"
                                    options={messageChannels(props.catalog)}
                                    loading={props.catalogLoading}
                                    allowManual={props.catalogError}
                                    value={JSON.parse(String(form.ignoredChannelIds)) as string[]}
                                    disabled={disabled}
                                    onChange={(ids) => edit("ignoredChannelIds", JSON.stringify(ids))}
                                />
                                <Fold
                                    summary="Preview sites"
                                    open={LINK_PLATFORMS.some((platform) => values[hostKey(platform)])}
                                >
                                    <div className="field-pair">
                                        {LINK_PLATFORMS.filter((platform) => form[platform]).map((platform) => (
                                            <label key={platform}>
                                                {LINK_PLATFORM_NAMES[platform]}
                                                <input
                                                    value={String(form[hostKey(platform)])}
                                                    placeholder={defaults[platform]}
                                                    disabled={disabled}
                                                    autoCapitalize="none"
                                                    spellCheck={false}
                                                    onChange={(event) => edit(hostKey(platform), event.target.value)}
                                                />
                                            </label>
                                        ))}
                                    </div>
                                </Fold>
                            </Split>
                        )
                    }}
                />
            </Plain>
        </div>
    )
}
