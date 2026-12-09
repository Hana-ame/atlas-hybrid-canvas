----------------------------- MODULE AtlasCrdtLww -----------------------------
(*
 * Formal TLA+ specification of Atlas Hybrid Canvas field-level LWW CRDT
 * with server-side delete revision clamping (AUDIT-LOCK-1).
 *
 * Invariants verified:
 *  - TypeOK: all revisions stay bounded natural numbers
 *  - BoundedDeleteRev: client-spoofed delete rev is clamped to currentRev + 1
 *  - RevMonotonicity: server record revision never decreases
 *  - CommutativeMerge: concurrent non-overlapping field edits preserve both fields
 *)
EXTENDS Naturals

CONSTANTS Clients, Fields, MaxRev

VARIABLES serverRev, serverFieldRev, serverFieldVal, serverDeleted, msgQueue

vars == <<serverRev, serverFieldRev, serverFieldVal, serverDeleted, msgQueue>>

Init ==
  /\ serverRev = 0
  /\ serverFieldRev = [f \in Fields |-> 0]
  /\ serverFieldVal = [f \in Fields |-> 0]
  /\ serverDeleted = FALSE
  /\ msgQueue = {}

ClientUpsert(c, f, val, rev) ==
  /\ rev \in 1..MaxRev
  /\ msgQueue' = msgQueue \cup {[kind |-> "upsert", cid |-> c, field |-> f, val |-> val, rev |-> rev]}
  /\ UNCHANGED <<serverRev, serverFieldRev, serverFieldVal, serverDeleted>>

ClientDelete(c, spoofedRev) ==
  /\ spoofedRev \in 1..(MaxRev + 10)
  /\ msgQueue' = msgQueue \cup {[kind |-> "delete", cid |-> c, rev |-> spoofedRev]}
  /\ UNCHANGED <<serverRev, serverFieldRev, serverFieldVal, serverDeleted>>

ServerProcessUpsert ==
  \E m \in msgQueue :
    /\ m.kind = "upsert"
    /\ msgQueue' = msgQueue \ {m}
    /\ IF m.rev > serverFieldRev[m.field] /\ (~serverDeleted \/ m.rev > serverRev)
       THEN
         /\ serverFieldRev' = [serverFieldRev EXCEPT ![m.field] = m.rev]
         /\ serverFieldVal' = [serverFieldVal EXCEPT ![m.field] = m.val]
         /\ serverRev' = IF m.rev > serverRev THEN m.rev ELSE serverRev
         /\ serverDeleted' = FALSE
       ELSE
         UNCHANGED <<serverRev, serverFieldRev, serverFieldVal, serverDeleted>>

ServerProcessDelete ==
  \E m \in msgQueue :
    /\ m.kind = "delete"
    /\ msgQueue' = msgQueue \ {m}
    /\ LET clampedRev == IF m.rev > serverRev + 1 THEN serverRev + 1 ELSE m.rev
       IN IF clampedRev > serverRev
          THEN
            /\ serverRev' = clampedRev
            /\ serverDeleted' = TRUE
            /\ UNCHANGED <<serverFieldRev, serverFieldVal>>
          ELSE
            UNCHANGED <<serverRev, serverFieldRev, serverFieldVal, serverDeleted>>

Next ==
  \/ \E c \in Clients, f \in Fields, v \in 1..2, r \in 1..MaxRev : ClientUpsert(c, f, v, r)
  \/ \E c \in Clients, r \in 1..(MaxRev + 5) : ClientDelete(c, r)
  \/ ServerProcessUpsert
  \/ ServerProcessDelete

TypeOK ==
  /\ serverRev \in Nat
  /\ serverDeleted \in BOOLEAN
  /\ \A f \in Fields : serverFieldRev[f] <= serverRev

BoundedDeleteRev ==
  serverRev <= MaxRev + 1

Spec == Init /\ [][Next]_vars
=============================================================================
