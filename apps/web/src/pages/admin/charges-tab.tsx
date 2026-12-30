import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { API_BASE, api, callApi } from "@/lib/api-client";
import { useAuthedQuery, useAuthedQueryKey } from "@/lib/authed-query.js";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useReducer, useRef, useState } from "react";
import {
  type ChargeStatus,
  chargesFilterReducer,
  initialChargesFilterState,
  isFiltered,
} from "./charges-tab.reducer";
import { formatDate, formatPence } from "./status-pill";

const PAGE_SIZE = 20;

const statusBadgeMap: Record<
  string,
  {
    variant:
      "success" | "warning" | "info" | "destructive" | "default" | "secondary";
    label: string;
  }
> = {
  paid: { variant: "success", label: "Paid" },
  unpaid: { variant: "warning", label: "Unpaid" },
  pending: { variant: "info", label: "Pending" },
  abandoned: { variant: "destructive", label: "Abandoned" },
  deleted: { variant: "secondary", label: "Deleted" },
  relieved: { variant: "secondary", label: "Relieved" },
};

// eslint-disable-next-line react-doctor/no-giant-component -- admin charges tab: filter bar + paginated table + row actions (refund, void, edit) all share the filters reducer + table query; splitting would mean lifting the reducer and queryClient through props for marginal benefit.
export function ChargesTab() {
  const queryClient = useQueryClient();
  const authedKey = useAuthedQueryKey();
  const [filters, dispatch] = useReducer(
    chargesFilterReducer,
    initialChargesFilterState,
  );
  const {
    page,
    status,
    showDeleted,
    dateFrom,
    dateTo,
    search,
    debouncedSearch,
  } = filters;
  type PaymentMethod = "cash" | "bank_transfer" | "card";
  type ConfirmAction =
    | { kind: "chase"; chargeId: string }
    | { kind: "void"; chargeId: string; reason: string }
    | { kind: "markPaid"; chargeId: string; paymentMethod: PaymentMethod }
    | {
        kind: "edit";
        chargeId: string;
        amountPence: number;
        description: string;
      };
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const handleExportUnpaidPdf = () => {
    setExporting(true);
    setExportError(null);
    // Raw fetch: endpoint returns a PDF blob, not JSON — openapi-fetch can't
    // handle binary downloads.
    fetch(`${API_BASE}/admin/charges/unpaid-pdf`, { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed (${res.status})`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `unpaid-charges-${new Date().toISOString().slice(0, 10)}.pdf`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        setExportError(message);
      })
      .finally(() => {
        setExporting(false);
      });
  };

  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      dispatch({ type: "commitSearch", value: search });
    }, 300);
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [search]);

  const {
    data: result,
    isLoading: chargesLoading,
    isError: chargesError,
  } = useAuthedQuery({
    queryKey: [
      "admin",
      "charges",
      page,
      PAGE_SIZE,
      status,
      showDeleted,
      dateFrom,
      dateTo,
      debouncedSearch,
    ],
    queryFn: () =>
      callApi(
        api.GET("/api/admin/charges", {
          params: {
            query: {
              page,
              pageSize: PAGE_SIZE,
              status,
              showDeleted,
              ...(dateFrom ? { dateFrom } : {}),
              ...(dateTo ? { dateTo } : {}),
              ...(debouncedSearch ? { search: debouncedSearch } : {}),
            },
          },
        }),
      ),
  });

  const { data: aggregates } = useAuthedQuery({
    queryKey: ["admin", "chargeAggregates", dateFrom, dateTo],
    queryFn: () =>
      callApi(
        api.GET("/api/admin/charge-aggregates", {
          params: {
            query: {
              ...(dateFrom ? { dateFrom } : {}),
              ...(dateTo ? { dateTo } : {}),
            },
          },
        }),
      ),
  });

  const chaseMutation = useMutation({
    mutationFn: (chargeId: string) =>
      callApi(
        api.POST("/api/admin/chase-payment", {
          body: { chargeId },
        }),
      ),
    onSuccess: () => {
      setConfirmAction(null);
      void queryClient.invalidateQueries({
        queryKey: authedKey(["admin", "charges"]),
      });
    },
  });

  const voidMutation = useMutation({
    mutationFn: (input: { chargeId: string; reason: string }) =>
      callApi(
        api.DELETE("/api/admin/charges/{chargeId}", {
          params: { path: { chargeId: input.chargeId } },
          body: { reason: input.reason },
        }),
      ),
    onSuccess: () => {
      setConfirmAction(null);
      void queryClient.invalidateQueries({
        queryKey: authedKey(["admin", "charges"]),
      });
      void queryClient.invalidateQueries({
        queryKey: authedKey(["admin", "chargeAggregates"]),
      });
    },
  });

  const markPaidMutation = useMutation({
    mutationFn: (input: { chargeId: string; paymentMethod: PaymentMethod }) =>
      callApi(
        api.POST("/api/admin/charges/{chargeId}/mark-paid", {
          params: { path: { chargeId: input.chargeId } },
          body: { paymentMethod: input.paymentMethod },
        }),
      ),
    onSuccess: () => {
      setConfirmAction(null);
      void queryClient.invalidateQueries({
        queryKey: authedKey(["admin", "charges"]),
      });
      void queryClient.invalidateQueries({
        queryKey: authedKey(["admin", "chargeAggregates"]),
      });
    },
  });

  const editMutation = useMutation({
    mutationFn: (input: {
      chargeId: string;
      amountPence: number;
      description: string;
    }) =>
      callApi(
        api.POST("/api/admin/charges/{chargeId}/edit", {
          params: { path: { chargeId: input.chargeId } },
          body: {
            amountPence: input.amountPence,
            description: input.description,
          },
        }),
      ),
    onSuccess: () => {
      setConfirmAction(null);
      void queryClient.invalidateQueries({
        queryKey: authedKey(["admin", "charges"]),
      });
      void queryClient.invalidateQueries({
        queryKey: authedKey(["admin", "chargeAggregates"]),
      });
    },
  });

  const totalPages = result
    ? Math.max(1, Math.ceil(result.total / PAGE_SIZE))
    : 1;

  const hasFilters = isFiltered(filters);

  return (
    <div className="flex flex-col gap-4">
      {/* Summary Cards */}
      {aggregates && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <SummaryCard
            title="Total Charged"
            amount={aggregates.totalCharged}
            count={
              aggregates.countPaid +
              aggregates.countUnpaid +
              aggregates.countPending +
              aggregates.countAbandoned
            }
            variant="default"
          />
          <SummaryCard
            title="Collected"
            amount={aggregates.totalPaid}
            count={aggregates.countPaid}
            variant="success"
          />
          <SummaryCard
            title="Outstanding"
            amount={aggregates.totalOutstanding}
            count={
              aggregates.countUnpaid +
              aggregates.countPending +
              aggregates.countAbandoned
            }
            variant="warning"
          />
          <SummaryCard
            title="Abandoned"
            amount={aggregates.totalAbandoned}
            count={aggregates.countAbandoned}
            variant="destructive"
          />
        </div>
      )}

      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-3">
        <Input
          type="text"
          placeholder="Search member or description…"
          value={search}
          onChange={(e) =>
            dispatch({ type: "setSearch", value: e.target.value })
          }
          className="w-full max-w-xs"
        />
        <Select
          value={status}
          onValueChange={(value) =>
            dispatch({ type: "setStatus", value: value as ChargeStatus })
          }
        >
          <SelectTrigger className="w-[160px]">
            <SelectValue placeholder="All Statuses" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="unpaid">Unpaid</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="paid">Paid</SelectItem>
            <SelectItem value="abandoned">Abandoned</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex items-center gap-1">
          <Label htmlFor="charges-date-from" className="text-stone-500">
            From
          </Label>
          <Input
            id="charges-date-from"
            type="date"
            value={dateFrom}
            onChange={(e) =>
              dispatch({ type: "setDateFrom", value: e.target.value })
            }
            className="w-auto"
          />
        </div>
        <div className="flex items-center gap-1">
          <Label htmlFor="charges-date-to" className="text-stone-500">
            To
          </Label>
          <Input
            id="charges-date-to"
            type="date"
            value={dateTo}
            onChange={(e) =>
              dispatch({ type: "setDateTo", value: e.target.value })
            }
            className="w-auto"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <Checkbox
            id="charges-show-deleted"
            checked={showDeleted}
            onCheckedChange={(checked) =>
              dispatch({ type: "setShowDeleted", value: checked === true })
            }
          />
          <Label htmlFor="charges-show-deleted" className="text-stone-600">
            Show deleted
          </Label>
        </div>
        {hasFilters && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => dispatch({ type: "clearFilters" })}
          >
            Clear filters
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          onClick={handleExportUnpaidPdf}
          disabled={exporting}
        >
          {exporting ? "Exporting…" : "Export unpaid PDF"}
        </Button>
      </div>
      {exportError && (
        <p className="text-sm text-red-600">
          Failed to export PDF: {exportError}
        </p>
      )}

      {/* Loading / Error */}
      {chargesLoading && <p className="text-stone-500">Loading…</p>}
      {chargesError && <p className="text-red-600">Failed to load charges.</p>}

      {/* Table */}
      {result && (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Member</TableHead>
                <TableHead>Description</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Payment Date</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.charges.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} className="text-center text-stone-500">
                    No charges found.
                  </TableCell>
                </TableRow>
              )}
              {result.charges.map((charge) => {
                const badge = statusBadgeMap[charge.status];
                return (
                  <TableRow
                    key={charge.id}
                    className={charge.status === "deleted" ? "opacity-60" : ""}
                  >
                    <TableCell>{formatDate(charge.chargeDate)}</TableCell>
                    <TableCell>
                      <div className="flex flex-col">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium">
                            {charge.memberId
                              ? charge.memberName
                              : "No member (paid without signing in)"}
                          </span>
                          {charge.memberCategory === "junior" && (
                            <Badge
                              variant="outline"
                              className="border-amber-300 text-xs text-amber-700"
                            >
                              Junior
                            </Badge>
                          )}
                        </div>
                        <span className="text-xs text-stone-500">
                          {charge.memberEmail}
                        </span>
                        {charge.paidByParents.length > 0 && (
                          <span className="mt-0.5 text-xs text-blue-700">
                            Paid by{" "}
                            {charge.paidByParents
                              .map((p) => p.name ?? p.email)
                              .join(", ")}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      {charge.description}
                      {charge.deletedReason && (
                        <div className="text-xs text-stone-400">
                          Deleted: {charge.deletedReason}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {formatPence(charge.amountPence)}
                    </TableCell>
                    <TableCell>
                      <Badge variant="default">{charge.source}</Badge>
                    </TableCell>
                    <TableCell>
                      {badge && (
                        <Badge variant={badge.variant}>{badge.label}</Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      {charge.paidAt ? formatDate(charge.paidAt) : "-"}
                    </TableCell>
                    <TableCell>
                      {(charge.status === "abandoned" ||
                        charge.status === "unpaid") && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label="Charge actions"
                              className="size-8 p-0"
                            >
                              <EllipsisIcon className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onSelect={() =>
                                setConfirmAction({
                                  kind: "chase",
                                  chargeId: charge.id,
                                })
                              }
                            >
                              Chase
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() =>
                                setConfirmAction({
                                  kind: "markPaid",
                                  chargeId: charge.id,
                                  paymentMethod: "cash",
                                })
                              }
                            >
                              Mark paid…
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() =>
                                setConfirmAction({
                                  kind: "edit",
                                  chargeId: charge.id,
                                  amountPence: charge.amountPence,
                                  description: charge.description,
                                })
                              }
                            >
                              Edit…
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="text-red-700 focus:bg-red-50 focus:text-red-800"
                              onSelect={() =>
                                setConfirmAction({
                                  kind: "void",
                                  chargeId: charge.id,
                                  reason: "",
                                })
                              }
                            >
                              Void…
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>

          {/* Pagination */}
          <div className="flex items-center justify-between text-sm">
            <span className="text-stone-500">
              {result.total} charge{result.total !== 1 ? "s" : ""} total
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  dispatch({ type: "setPage", value: Math.max(1, page - 1) })
                }
                disabled={page <= 1}
              >
                Previous
              </Button>
              <span className="text-stone-600">
                Page {page} of {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  dispatch({
                    type: "setPage",
                    value: Math.min(totalPages, page + 1),
                  })
                }
                disabled={page >= totalPages}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      )}

      <ChaseConfirmDialog
        action={confirmAction?.kind === "chase" ? confirmAction : null}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null);
        }}
        onConfirm={(chargeId) => chaseMutation.mutate(chargeId)}
        isPending={chaseMutation.isPending}
        isError={chaseMutation.isError}
      />

      <VoidConfirmDialog
        action={confirmAction?.kind === "void" ? confirmAction : null}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null);
        }}
        onReasonChange={(reason) =>
          setConfirmAction((prev) =>
            prev?.kind === "void" ? { ...prev, reason } : prev,
          )
        }
        onConfirm={(input) => voidMutation.mutate(input)}
        isPending={voidMutation.isPending}
        isError={voidMutation.isError}
      />

      <MarkPaidConfirmDialog
        action={confirmAction?.kind === "markPaid" ? confirmAction : null}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null);
        }}
        onPaymentMethodChange={(paymentMethod) =>
          setConfirmAction((prev) =>
            prev?.kind === "markPaid" ? { ...prev, paymentMethod } : prev,
          )
        }
        onConfirm={(input) => markPaidMutation.mutate(input)}
        isPending={markPaidMutation.isPending}
        isError={markPaidMutation.isError}
      />

      <EditChargeDialog
        action={confirmAction?.kind === "edit" ? confirmAction : null}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null);
        }}
        onAmountChange={(amountPence) =>
          setConfirmAction((prev) =>
            prev?.kind === "edit" ? { ...prev, amountPence } : prev,
          )
        }
        onDescriptionChange={(description) =>
          setConfirmAction((prev) =>
            prev?.kind === "edit" ? { ...prev, description } : prev,
          )
        }
        onConfirm={(input) => editMutation.mutate(input)}
        isPending={editMutation.isPending}
        isError={editMutation.isError}
      />
    </div>
  );
}

type PaymentMethod = "cash" | "bank_transfer" | "card";

const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: "Cash",
  bank_transfer: "Bank transfer",
  card: "Card",
};

function MarkPaidConfirmDialog({
  action,
  onOpenChange,
  onPaymentMethodChange,
  onConfirm,
  isPending,
  isError,
}: {
  action: { chargeId: string; paymentMethod: PaymentMethod } | null;
  onOpenChange: (open: boolean) => void;
  onPaymentMethodChange: (paymentMethod: PaymentMethod) => void;
  onConfirm: (input: {
    chargeId: string;
    paymentMethod: PaymentMethod;
  }) => void;
  isPending: boolean;
  isError: boolean;
}) {
  return (
    <Dialog open={action !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark this charge as paid?</DialogTitle>
          <DialogDescription>
            Records the charge as paid outside Stripe, for cash or bank
            transfers collected directly. No payment confirmation email is sent.
          </DialogDescription>
        </DialogHeader>
        <div className="mt-4 flex flex-col gap-2">
          <Label htmlFor="mark-paid-method" className="text-sm font-medium">
            Payment method
          </Label>
          <Select
            value={action?.paymentMethod ?? "cash"}
            onValueChange={(v) => onPaymentMethodChange(v as PaymentMethod)}
          >
            <SelectTrigger id="mark-paid-method" className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).map(
                (m) => (
                  <SelectItem key={m} value={m}>
                    {PAYMENT_METHOD_LABELS[m]}
                  </SelectItem>
                ),
              )}
            </SelectContent>
          </Select>
        </div>
        {isError && (
          <p className="mt-2 text-sm text-red-600">
            Failed to mark paid. Try again.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!action || isPending}
            onClick={() => {
              if (action) {
                onConfirm({
                  chargeId: action.chargeId,
                  paymentMethod: action.paymentMethod,
                });
              }
            }}
          >
            {isPending ? "Marking…" : "Mark paid"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditChargeDialog({
  action,
  onOpenChange,
  onAmountChange,
  onDescriptionChange,
  onConfirm,
  isPending,
  isError,
}: {
  action: {
    chargeId: string;
    amountPence: number;
    description: string;
  } | null;
  onOpenChange: (open: boolean) => void;
  onAmountChange: (amountPence: number) => void;
  onDescriptionChange: (description: string) => void;
  onConfirm: (input: {
    chargeId: string;
    amountPence: number;
    description: string;
  }) => void;
  isPending: boolean;
  isError: boolean;
}) {
  const amountPounds =
    action !== null ? (action.amountPence / 100).toFixed(2) : "";
  const canSave =
    action !== null &&
    action.description.trim() !== "" &&
    action.amountPence >= 0;

  return (
    <Dialog open={action !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit charge</DialogTitle>
          <DialogDescription>
            Use this to correct a charge raised with the wrong category (for
            example, an adult match donation applied to a junior). The member
            and date are unchanged.
          </DialogDescription>
        </DialogHeader>
        <div className="mt-4 flex flex-col gap-3">
          <div className="flex flex-col gap-2">
            <Label htmlFor="edit-charge-amount" className="text-sm font-medium">
              Amount (£)
            </Label>
            <Input
              id="edit-charge-amount"
              type="number"
              step="0.01"
              min="0"
              value={amountPounds}
              onChange={(e) => {
                const parsed = Number.parseFloat(e.target.value);
                onAmountChange(
                  Number.isFinite(parsed) ? Math.round(parsed * 100) : 0,
                );
              }}
              className="w-32"
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label
              htmlFor="edit-charge-description"
              className="text-sm font-medium"
            >
              Description
            </Label>
            <Input
              id="edit-charge-description"
              type="text"
              value={action?.description ?? ""}
              onChange={(e) => onDescriptionChange(e.target.value)}
              maxLength={500}
            />
          </div>
        </div>
        {isError && (
          <p className="mt-2 text-sm text-red-600">
            Failed to save. The charge may have been paid or voided in the
            meantime.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!canSave || isPending}
            onClick={() => {
              if (action) {
                onConfirm({
                  chargeId: action.chargeId,
                  amountPence: action.amountPence,
                  description: action.description.trim(),
                });
              }
            }}
          >
            {isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EllipsisIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
      <circle cx="5" cy="12" r="1" />
    </svg>
  );
}

function ChaseConfirmDialog({
  action,
  onOpenChange,
  onConfirm,
  isPending,
  isError,
}: {
  action: { chargeId: string } | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (chargeId: string) => void;
  isPending: boolean;
  isError: boolean;
}) {
  return (
    <Dialog open={action !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Chase this charge?</DialogTitle>
          <DialogDescription>
            Sends a payment-reminder email to the member. The charge stays
            outstanding.
          </DialogDescription>
        </DialogHeader>
        {isError && (
          <p className="mt-2 text-sm text-red-600">
            Failed to send reminder. Try again.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!action || isPending}
            onClick={() => {
              if (action) onConfirm(action.chargeId);
            }}
          >
            {isPending ? "Sending…" : "Send reminder"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VoidConfirmDialog({
  action,
  onOpenChange,
  onReasonChange,
  onConfirm,
  isPending,
  isError,
}: {
  action: { chargeId: string; reason: string } | null;
  onOpenChange: (open: boolean) => void;
  onReasonChange: (reason: string) => void;
  onConfirm: (input: { chargeId: string; reason: string }) => void;
  isPending: boolean;
  isError: boolean;
}) {
  const reason = action?.reason ?? "";
  const trimmed = reason.trim();
  return (
    <Dialog open={action !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Void this charge?</DialogTitle>
          <DialogDescription>
            Soft-deletes the charge so it no longer counts as outstanding and
            the member is not chased. Cannot be undone from the UI.
          </DialogDescription>
        </DialogHeader>
        <div className="mt-4 flex flex-col gap-2">
          <Label htmlFor="void-reason" className="text-sm font-medium">
            Reason (required)
          </Label>
          <Textarea
            id="void-reason"
            value={reason}
            onChange={(e) => onReasonChange(e.target.value)}
            placeholder="e.g. matchday cancelled, charge raised in error"
            rows={3}
            maxLength={500}
          />
        </div>
        {isError && (
          <p className="mt-2 text-sm text-red-600">
            Failed to void. Try again.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={!action || isPending || trimmed.length === 0}
            onClick={() => {
              if (action && trimmed.length > 0) {
                onConfirm({ chargeId: action.chargeId, reason: trimmed });
              }
            }}
          >
            {isPending ? "Voiding…" : "Void charge"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SummaryCard({
  title,
  amount,
  count,
  variant,
}: {
  title: string;
  amount: number;
  count: number;
  variant: "default" | "success" | "warning" | "destructive";
}) {
  const borderColorMap: Record<string, string> = {
    default: "",
    success: "border-l-green-500",
    warning: "border-l-yellow-500",
    destructive: "border-l-red-500",
  };

  return (
    <Card className={`border-l-4 ${borderColorMap[variant]}`}>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-stone-500">
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-xl font-bold">{formatPence(amount)}</div>
        <p className="text-xs text-stone-500">
          {count} charge{count !== 1 ? "s" : ""}
        </p>
      </CardContent>
    </Card>
  );
}
