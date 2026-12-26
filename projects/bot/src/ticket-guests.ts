import { TICKET_MEMBER_PERMISSIONS, TICKET_SEND, type TicketChannelSnapshot } from "@neonflux/contracts/tickets"
import { errors, type Client } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"

// Guests are the members staff let into a private ticket besides its requester. Each has an overwrite of their own in its channel, of which
// NeonFlux changes only the permissions a ticket gives, so whatever else staff set there stays
const own = (channel: TicketChannelSnapshot, userId: string) => {
    const row = channel.overwrites.find((entry) => entry.type === "member" && entry.id === userId)
    return { allow: BigInt(row?.allow ?? "0"), deny: BigInt(row?.deny ?? "0") }
}
const write = (client: Client, channelId: string, userId: string, allow: bigint, deny: bigint) =>
    client.channels.setPermissionOverwrite(channelId, { id: userId, type: "member", allow, deny }, { timeoutMs: 5000 })

/** Lets a member view the ticket's channel, read its history and write */
export function letGuestIn(client: Client, channel: TicketChannelSnapshot, userId: string) {
    const { allow, deny } = own(channel, userId)
    return write(
        client,
        channel.channelId,
        userId,
        allow | TICKET_MEMBER_PERMISSIONS,
        deny & ~TICKET_MEMBER_PERMISSIONS,
    )
}

/** Takes a member out again. An overwrite that held nothing else goes with it, and one that is gone already counts as done */
export function takeGuestOut(client: Client, channel: TicketChannelSnapshot, userId: string) {
    const { allow, deny } = own(channel, userId),
        rest = allow & ~TICKET_MEMBER_PERMISSIONS
    return (
        rest || deny
            ? write(client, channel.channelId, userId, rest, deny)
            : client.channels.removePermissionOverwrite(channel.channelId, userId, { timeoutMs: 5000 })
    ).pipe(Effect.catch((error) => (errors.isNotFound(error) ? Effect.void : Effect.fail(error))))
}

/** Takes the right to write away from each guest who has it, before a close makes the ticket read only for everyone. Answers whom it took it from */
export function silenceGuests(
    client: Client,
    channel: TicketChannelSnapshot,
    guestIds: readonly string[],
    mask: bigint,
) {
    return Effect.gen(function* () {
        const writing = guestIds.filter((id) => own(channel, id).allow & mask)
        for (const id of writing) {
            const { allow, deny } = own(channel, id)
            yield* write(client, channel.channelId, id, allow & ~mask, deny)
        }
        return writing
    })
}

/** Lets guests write again, and answers for whom that did not work. !ticket add does it for one of them */
export function letGuestsWrite(client: Client, channel: TicketChannelSnapshot, guestIds: readonly string[]) {
    return Effect.filter(guestIds, (id) => {
        const { allow, deny } = own(channel, id)
        return write(client, channel.channelId, id, allow | TICKET_SEND, deny & ~TICKET_SEND).pipe(
            Effect.as(false),
            Effect.catch(() => Effect.succeed(true)),
        )
    })
}
