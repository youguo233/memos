package api

import (
	"context"

	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

const (
	// reasonPersonalPasswordAuthDisabled marks a password sign-in refused by the
	// account's own "disallow password login" setting.
	reasonPersonalPasswordAuthDisabled  = "PERSONAL_PASSWORD_AUTH_DISABLED"
	personalPasswordAuthDisabledMessage = "password sign-in is disabled for this account; use a passkey or single sign-on"
	// lastAlternativeLoginMessage is returned when removing a passkey or linked
	// identity would leave an account that disallows password login with no way in.
	lastAlternativeLoginMessage = "cannot remove the last passkey or linked identity while password login is disabled for this account"
)

// userDisallowsPasswordAuth reports whether the user personally disabled
// password sign-in for their own account.
func (s *APIService) userDisallowsPasswordAuth(ctx context.Context, userID int32) (bool, error) {
	setting, err := s.Store.GetUserSetting(ctx, &store.FindUserSetting{
		UserID: &userID,
		Key:    storepb.UserSetting_GENERAL,
	})
	if err != nil {
		return false, err
	}
	return setting.GetGeneral().GetDisallowPasswordAuth(), nil
}

// countAlternativeLogins counts the user's passkeys and linked identities.
// excludePasskeyID and excludeIdentityID, when non-zero, are treated as already
// removed so callers can check what remains after a deletion.
func (s *APIService) countAlternativeLogins(ctx context.Context, userID int32, excludePasskeyID, excludeIdentityID int32) (int, error) {
	passkeys, err := s.Store.ListUserPasskeys(ctx, &store.FindUserPasskey{UserID: &userID})
	if err != nil {
		return 0, err
	}
	identities, err := s.Store.ListUserIdentities(ctx, &store.FindUserIdentity{UserID: &userID})
	if err != nil {
		return 0, err
	}
	count := 0
	for _, p := range passkeys {
		if excludePasskeyID != 0 && p.ID == excludePasskeyID {
			continue
		}
		count++
	}
	for _, id := range identities {
		if excludeIdentityID != 0 && id.ID == excludeIdentityID {
			continue
		}
		count++
	}
	return count, nil
}

// checkKeepsAlternativeLogin blocks removing a passkey or linked identity when
// the account personally disallows password login and nothing else would remain.
func (s *APIService) checkKeepsAlternativeLogin(ctx context.Context, userID int32, excludePasskeyID, excludeIdentityID int32) error {
	disallowed, err := s.userDisallowsPasswordAuth(ctx, userID)
	if err != nil {
		return status.Errorf(codes.Internal, "failed to get user general setting: %v", err)
	}
	if !disallowed {
		return nil
	}
	remaining, err := s.countAlternativeLogins(ctx, userID, excludePasskeyID, excludeIdentityID)
	if err != nil {
		return status.Errorf(codes.Internal, "failed to count passkeys and linked identities: %v", err)
	}
	if remaining == 0 {
		return status.Error(codes.FailedPrecondition, lastAlternativeLoginMessage)
	}
	return nil
}

// newPersonalPasswordAuthDisabledError is the sign-in refusal for an account
// that personally disabled password login.
func newPersonalPasswordAuthDisabledError() error {
	st := status.New(codes.PermissionDenied, personalPasswordAuthDisabledMessage)
	detailed, err := st.WithDetails(&errdetails.ErrorInfo{Reason: reasonPersonalPasswordAuthDisabled, Domain: errorInfoDomain})
	if err != nil {
		return st.Err()
	}
	return detailed.Err()
}
