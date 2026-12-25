import {
    ReportManageResult,
    ReportQueryResult,
    ReportSubmitResult,
    type ReportManageRequest,
    type ReportQueryRequest,
    type ReportSubmitRequest,
} from "@neonflux/contracts/reports"
import { Data, Effect, Schema } from "effect"
import { createBackendRequest, failureFields } from "./backend-http.ts"
import type { BackendConfig } from "./config.ts"

export class ReportStoreError extends Data.TaggedError("ReportStoreError")<{
    readonly operation: string
    readonly status: number | null
    readonly code?: string
    readonly reason?: string
}> {}
export interface ReportStore {
    submit(input: ReportSubmitRequest): Effect.Effect<ReportSubmitResult, ReportStoreError>
    query(input: ReportQueryRequest): Effect.Effect<ReportQueryResult, ReportStoreError>
    manage(input: ReportManageRequest): Effect.Effect<ReportManageResult, ReportStoreError>
}
export function createReportStore(config: BackendConfig): ReportStore {
    const request = createBackendRequest(config)
    const call = <A>(
        operation: string,
        input: unknown,
        schema: Schema.Codec<A>,
        matches: (value: A) => boolean = () => true,
    ) =>
        request(`/reports/${operation}`, input).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })),
            Effect.filterOrFail(matches, () => new ReportStoreError({ operation, status: null })),
            Effect.mapError((error) => new ReportStoreError({ operation, ...failureFields(error) })),
        )
    return {
        submit: (input) =>
            call(
                "submit",
                input,
                ReportSubmitResult,
                (v) => v.type !== "recorded" || v.report.messageId === input.message.messageId,
            ),
        query: (input) => call("query", input, ReportQueryResult, (v) => v.type === input.operation.type),
        manage: (input) =>
            call("manage", input, ReportManageResult, (v) => {
                const op = input.operation
                return op.type === "block" || op.type === "unblock"
                    ? v.type === "block" && v.userId === op.userId && v.blocked === (op.type === "block")
                    : v.type === "report" && (v.report === null || v.report.reportNo === op.reportNo)
            }),
    }
}
