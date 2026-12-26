export interface PickerOption {
    id: string
    name: string
    /** What tells it apart from another choice of the same name */
    detail?: string | undefined
}

const searchText = (value: string) =>
    value
        .normalize("NFC")
        .replace(/[\uFE0E\uFE0F]/g, "")
        .toLowerCase()

/** Channels and roles are written with a sign in front, which their names do not have */
const unsigned = (value: string) => value.replace(/^[#@]+/, "")
/** The ID in a pasted channel, role or member mention, and any other text as typed */
export const pickerQuery = (query: string) => /^\s*<(?:#|@[&!]?)(\d+)>\s*$/.exec(query)?.[1] ?? query
/** Ranks options by exact ID, name prefix, ID prefix, then subsequence distance */
export function fuzzyOptions(options: PickerOption[], query: string): PickerOption[] {
    const needle = unsigned(searchText(pickerQuery(query)).trim())
    if (!needle) return options
    const score = (option: PickerOption) => {
        const name = unsigned(searchText(option.name))
        if (option.id === needle) return -2
        if (name.startsWith(needle)) return -1
        if (/^\d+$/.test(needle) && option.id.startsWith(needle)) return 0
        let position = 0,
            total = 0
        for (const letter of needle) {
            const index = name.indexOf(letter, position)
            if (index < 0) return Infinity
            total += index - position
            position = index + letter.length
        }
        return total
    }
    return options
        .map((option) => ({ option, score: score(option) }))
        .filter((row) => Number.isFinite(row.score))
        .sort((a, b) => a.score - b.score || a.option.name.localeCompare(b.option.name))
        .map((row) => row.option)
}
