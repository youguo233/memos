package api

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"github.com/usememos/memos/internal/random"
	"github.com/usememos/memos/provider/idp/alipay"
	"github.com/usememos/memos/server/auth"
	"github.com/usememos/memos/store"
)

// Alipay mobile outside-app login uses a server-side pending attempt because the
// OAuth callback usually lands in Alipay's webview, which does not share
// sessionStorage with the phone browser that started the flow.
//
//	POST /api/v1/alipay-mobile/attempts
//	GET  /api/v1/alipay-mobile/attempts/{id}
//	POST /api/v1/alipay-mobile/attempts/{id}/authorize
//	POST /api/v1/alipay-mobile/attempts/{id}/confirm
//	POST /api/v1/alipay-mobile/attempts/{id}/claim

const (
	alipayMobileAttemptTTL       = 10 * time.Minute
	alipayMobileFlowSignIn       = "signin"
	alipayMobileFlowLink         = "link"
	alipayMobileStatusPending    = "pending"
	alipayMobileStatusAuthorized = "authorized"
	alipayMobileStatusConfirmed  = "confirmed"
	alipayMobileStatusClaimed    = "claimed"
	alipayBuiltinBrowserAppID    = "20000067"
)

type alipayMobileAttempt struct {
	ID                   string
	ClaimSecretHash      string
	ConfirmationCode     string
	IdentityProviderName string
	FlowMode             string
	ReturnURL            string
	RedirectURI          string
	LinkingUserID        int32
	LinkingUserName      string
	Status               string
	UserID               int32
	ProviderUID          string
	ExternUID            string
	CreatedAt            time.Time
	ExpiresAt            time.Time
}

var alipayMobileAttempts = struct {
	sync.Mutex
	m map[string]*alipayMobileAttempt
}{m: map[string]*alipayMobileAttempt{}}

func hashAlipayClaimSecret(secret string) string {
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:])
}

func generateAlipayConfirmationCode() (string, error) {
	// Avoid ambiguous characters (0/O, 1/I/L).
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	raw, err := random.String(6)
	if err != nil {
		return "", err
	}
	var b strings.Builder
	b.Grow(6)
	for i := 0; i < 6; i++ {
		b.WriteByte(alphabet[int(raw[i])%len(alphabet)])
	}
	return b.String(), nil
}

func purgeExpiredAlipayMobileAttemptsLocked(now time.Time) {
	for id, attempt := range alipayMobileAttempts.m {
		if now.After(attempt.ExpiresAt) {
			delete(alipayMobileAttempts.m, id)
		}
	}
}

func putAlipayMobileAttempt(attempt *alipayMobileAttempt) {
	alipayMobileAttempts.Lock()
	defer alipayMobileAttempts.Unlock()
	purgeExpiredAlipayMobileAttemptsLocked(time.Now())
	alipayMobileAttempts.m[attempt.ID] = attempt
}

func getAlipayMobileAttempt(id string) (*alipayMobileAttempt, bool) {
	alipayMobileAttempts.Lock()
	defer alipayMobileAttempts.Unlock()
	now := time.Now()
	purgeExpiredAlipayMobileAttemptsLocked(now)
	attempt, ok := alipayMobileAttempts.m[id]
	if !ok {
		return nil, false
	}
	if now.After(attempt.ExpiresAt) {
		delete(alipayMobileAttempts.m, id)
		return nil, false
	}
	// Return a shallow copy so handlers can read without holding the lock.
	cp := *attempt
	return &cp, true
}

func updateAlipayMobileAttempt(id string, fn func(*alipayMobileAttempt) error) (*alipayMobileAttempt, error) {
	alipayMobileAttempts.Lock()
	defer alipayMobileAttempts.Unlock()
	now := time.Now()
	purgeExpiredAlipayMobileAttemptsLocked(now)
	attempt, ok := alipayMobileAttempts.m[id]
	if !ok || now.After(attempt.ExpiresAt) {
		if ok {
			delete(alipayMobileAttempts.m, id)
		}
		return nil, errAlipayMobileAttemptNotFound
	}
	if err := fn(attempt); err != nil {
		return nil, err
	}
	cp := *attempt
	return &cp, nil
}

var errAlipayMobileAttemptNotFound = statusError{code: http.StatusNotFound, message: "attempt not found or expired"}
var errAlipayMobileInvalidSecret = statusError{code: http.StatusUnauthorized, message: "invalid claim secret"}
var errAlipayMobileBadState = statusError{code: http.StatusConflict, message: "attempt is not in the expected state"}

type statusError struct {
	code    int
	message string
}

func (e statusError) Error() string { return e.message }

func wrapAlipayMobileLaunchURL(authorizeURL string) string {
	scheme := "alipays://platformapi/startapp?appId=" + alipayBuiltinBrowserAppID + "&url=" + url.QueryEscape(authorizeURL)
	return "https://ds.alipay.com/?scheme=" + url.QueryEscape(scheme)
}

func (s *APIService) currentUserFromHTTP(r *http.Request) *store.User {
	authn := auth.NewAuthenticator(s.Store, s.Secret)
	u, err := authn.AuthenticateToUser(r.Context(), r.Header.Get("Authorization"), r.Header.Get("Cookie"))
	if err != nil || u == nil || u.RowStatus != store.Normal {
		return nil
	}
	return u
}

func (s *APIService) signInContextFromHTTP(r *http.Request) context.Context {
	md := metadata.MD{}
	for k, v := range r.Header {
		md.Append(strings.ToLower(k), v...)
	}
	return WithHeaderCarrier(metadata.NewIncomingContext(r.Context(), md))
}

func applyHeaderCarrierCookies(w http.ResponseWriter, ctx context.Context) {
	if carrier := GetHeaderCarrier(ctx); carrier != nil {
		for k, v := range carrier.All() {
			w.Header().Add(k, v)
		}
	}
}

// RegisterAlipayMobileRoutes mounts the Alipay mobile attempt endpoints.
func (s *APIService) RegisterAlipayMobileRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/alipay-mobile/attempts", s.handleAlipayMobileCreateAttempt)
	mux.HandleFunc("GET /api/v1/alipay-mobile/attempts/{id}", s.handleAlipayMobileGetAttempt)
	mux.HandleFunc("POST /api/v1/alipay-mobile/attempts/{id}/authorize", s.handleAlipayMobileAuthorize)
	mux.HandleFunc("POST /api/v1/alipay-mobile/attempts/{id}/confirm", s.handleAlipayMobileConfirm)
	mux.HandleFunc("POST /api/v1/alipay-mobile/attempts/{id}/claim", s.handleAlipayMobileClaim)
}

type alipayMobileCreateRequest struct {
	IdentityProvider string `json:"identityProvider"`
	FlowMode         string `json:"flowMode"`
	ReturnURL        string `json:"returnUrl"`
	LinkingUserName  string `json:"linkingUserName"`
	RedirectURI      string `json:"redirectUri"`
}

func (s *APIService) handleAlipayMobileCreateAttempt(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	var req alipayMobileCreateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		jsonError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	flowMode := strings.TrimSpace(req.FlowMode)
	if flowMode == "" {
		flowMode = alipayMobileFlowSignIn
	}
	if flowMode != alipayMobileFlowSignIn && flowMode != alipayMobileFlowLink {
		jsonError(w, http.StatusBadRequest, "invalid flowMode")
		return
	}

	idpUID, err := ExtractIdentityProviderUIDFromName(req.IdentityProvider)
	if err != nil {
		jsonError(w, http.StatusBadRequest, "invalid identity provider name")
		return
	}
	identityProvider, err := s.Store.GetIdentityProvider(r.Context(), &store.FindIdentityProvider{UID: &idpUID})
	if err != nil || identityProvider == nil {
		jsonError(w, http.StatusBadRequest, "identity provider not found")
		return
	}
	alipayConfig := identityProvider.Config.GetAlipayConfig()
	if alipayConfig == nil {
		jsonError(w, http.StatusBadRequest, "identity provider is not Alipay")
		return
	}
	alipayIDP, err := alipay.NewIdentityProvider(alipayConfig)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "invalid Alipay configuration")
		return
	}

	var linkingUserID int32
	linkingUserName := strings.TrimSpace(req.LinkingUserName)
	if flowMode == alipayMobileFlowLink {
		user := s.currentUserFromHTTP(r)
		if user == nil {
			jsonError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		if linkingUserName == "" {
			jsonError(w, http.StatusBadRequest, "linkingUserName is required")
			return
		}
		target, err := s.resolveUserFromName(r.Context(), linkingUserName)
		if err != nil || target == nil || target.ID != user.ID {
			jsonError(w, http.StatusForbidden, "linking user mismatch")
			return
		}
		linkingUserID = user.ID
	}

	claimSecret, err := random.String(32)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "failed to create attempt")
		return
	}
	confirmationCode, err := generateAlipayConfirmationCode()
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "failed to create attempt")
		return
	}
	attemptID := random.UUID()
	now := time.Now()
	redirectURI := strings.TrimSpace(req.RedirectURI)
	if redirectURI == "" {
		redirectURI = absoluteCallbackURL(r)
	} else if !validAlipayCallbackURI(redirectURI) {
		jsonError(w, http.StatusBadRequest, "invalid redirectUri")
		return
	}
	authorizeURL, err := alipayIDP.AuthURL(redirectURI, attemptID)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "failed to build authorize URL")
		return
	}
	attempt := &alipayMobileAttempt{
		ID:                   attemptID,
		ClaimSecretHash:      hashAlipayClaimSecret(claimSecret),
		ConfirmationCode:     confirmationCode,
		IdentityProviderName: req.IdentityProvider,
		FlowMode:             flowMode,
		ReturnURL:            req.ReturnURL,
		RedirectURI:          redirectURI,
		LinkingUserID:        linkingUserID,
		LinkingUserName:      linkingUserName,
		Status:               alipayMobileStatusPending,
		CreatedAt:            now,
		ExpiresAt:            now.Add(alipayMobileAttemptTTL),
	}
	putAlipayMobileAttempt(attempt)

	writeJSON(w, http.StatusOK, map[string]any{
		"attemptId":        attemptID,
		"claimSecret":      claimSecret,
		"confirmationCode": confirmationCode,
		"authorizeUrl":     authorizeURL,
		"launchUrl":        wrapAlipayMobileLaunchURL(authorizeURL),
		"flowMode":         flowMode,
		"returnUrl":        req.ReturnURL,
		"expiresAt":        attempt.ExpiresAt.UTC().Format(time.RFC3339),
	})
}

func validAlipayCallbackURI(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil {
		return false
	}
	if parsed.Scheme != "https" && parsed.Scheme != "http" {
		return false
	}
	if parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return false
	}
	return parsed.Path == "/auth/callback"
}

func absoluteCallbackURL(r *http.Request) string {
	host := firstNonEmpty(firstHeader(r, "X-Forwarded-Host"), r.Host)
	proto := firstHeader(r, "X-Forwarded-Proto")
	if proto == "" {
		proto = "http"
		if r.TLS != nil {
			proto = "https"
		}
	}
	return proto + "://" + host + "/auth/callback"
}

func (s *APIService) handleAlipayMobileGetAttempt(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	attempt, ok := getAlipayMobileAttempt(id)
	if !ok {
		jsonError(w, http.StatusNotFound, "attempt not found or expired")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"attemptId":        attempt.ID,
		"status":           attempt.Status,
		"confirmationCode": attempt.ConfirmationCode,
		"flowMode":         attempt.FlowMode,
		"returnUrl":        attempt.ReturnURL,
		"expiresAt":        attempt.ExpiresAt.UTC().Format(time.RFC3339),
	})
}

type alipayMobileAuthorizeRequest struct {
	Code        string `json:"code"`
	RedirectURI string `json:"redirectUri"`
	ClaimSecret string `json:"claimSecret"`
}

func (s *APIService) handleAlipayMobileAuthorize(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	var req alipayMobileAuthorizeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		jsonError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if strings.TrimSpace(req.Code) == "" {
		jsonError(w, http.StatusBadRequest, "code is required")
		return
	}
	attempt, ok := getAlipayMobileAttempt(id)
	if !ok {
		jsonError(w, http.StatusNotFound, "attempt not found or expired")
		return
	}
	redirectURI := strings.TrimSpace(attempt.RedirectURI)
	if redirectURI == "" {
		redirectURI = strings.TrimSpace(req.RedirectURI)
	}
	if redirectURI == "" {
		redirectURI = absoluteCallbackURL(r)
	}
	if attempt.Status != alipayMobileStatusPending {
		// Idempotent re-entry after a reload in Alipay's webview.
		if attempt.Status == alipayMobileStatusAuthorized || attempt.Status == alipayMobileStatusConfirmed {
			writeJSON(w, http.StatusOK, map[string]any{
				"status":            attempt.Status,
				"confirmationCode":  attempt.ConfirmationCode,
				"needsConfirmation": true,
				"flowMode":          attempt.FlowMode,
			})
			return
		}
		jsonError(w, http.StatusConflict, "attempt already finished")
		return
	}

	identityProvider, userInfo, err := s.resolveSSOIdentity(r.Context(), attempt.IdentityProviderName, req.Code, redirectURI, "")
	if err != nil {
		st, _ := status.FromError(err)
		jsonError(w, http.StatusBadRequest, st.Message())
		return
	}

	secretOK := subtle.ConstantTimeCompare(
		[]byte(hashAlipayClaimSecret(req.ClaimSecret)),
		[]byte(attempt.ClaimSecretHash),
	) == 1 && req.ClaimSecret != ""

	if attempt.FlowMode == alipayMobileFlowLink {
		updated, err := updateAlipayMobileAttempt(id, func(a *alipayMobileAttempt) error {
			if a.Status != alipayMobileStatusPending {
				return errAlipayMobileBadState
			}
			a.ProviderUID = identityProvider.Uid
			a.ExternUID = userInfo.Identifier
			if secretOK {
				a.Status = alipayMobileStatusConfirmed
			} else {
				a.Status = alipayMobileStatusAuthorized
			}
			return nil
		})
		if err != nil {
			writeAlipayMobileErr(w, err)
			return
		}
		if secretOK {
			s.finishAlipayMobileLinkClaim(w, r, updated, req.ClaimSecret)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"status":            updated.Status,
			"confirmationCode":  updated.ConfirmationCode,
			"needsConfirmation": true,
			"flowMode":          updated.FlowMode,
		})
		return
	}

	user, err := s.resolveSSOUser(r.Context(), nil, identityProvider, userInfo)
	if err != nil {
		st, _ := status.FromError(err)
		code := http.StatusBadRequest
		if st.Code() == codes.PermissionDenied {
			code = http.StatusForbidden
		}
		jsonError(w, code, st.Message())
		return
	}
	if user.RowStatus == store.Archived {
		jsonError(w, http.StatusForbidden, "user has been archived")
		return
	}

	updated, err := updateAlipayMobileAttempt(id, func(a *alipayMobileAttempt) error {
		if a.Status != alipayMobileStatusPending {
			return errAlipayMobileBadState
		}
		a.UserID = user.ID
		a.ProviderUID = identityProvider.Uid
		a.ExternUID = userInfo.Identifier
		if secretOK {
			a.Status = alipayMobileStatusConfirmed
		} else {
			a.Status = alipayMobileStatusAuthorized
		}
		return nil
	})
	if err != nil {
		writeAlipayMobileErr(w, err)
		return
	}

	if secretOK {
		s.finishAlipayMobileSignInClaim(w, r, updated, req.ClaimSecret)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"status":            updated.Status,
		"confirmationCode":  updated.ConfirmationCode,
		"needsConfirmation": true,
		"flowMode":          updated.FlowMode,
	})
}

func (s *APIService) handleAlipayMobileConfirm(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	updated, err := updateAlipayMobileAttempt(id, func(a *alipayMobileAttempt) error {
		if a.Status == alipayMobileStatusConfirmed || a.Status == alipayMobileStatusClaimed {
			return nil
		}
		if a.Status != alipayMobileStatusAuthorized {
			return errAlipayMobileBadState
		}
		a.Status = alipayMobileStatusConfirmed
		return nil
	})
	if err != nil {
		writeAlipayMobileErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":           updated.Status,
		"confirmationCode": updated.ConfirmationCode,
		"flowMode":         updated.FlowMode,
	})
}

type alipayMobileClaimRequest struct {
	ClaimSecret string `json:"claimSecret"`
}

func (s *APIService) handleAlipayMobileClaim(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	var req alipayMobileClaimRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		jsonError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	attempt, ok := getAlipayMobileAttempt(id)
	if !ok {
		jsonError(w, http.StatusNotFound, "attempt not found or expired")
		return
	}
	if attempt.FlowMode == alipayMobileFlowLink {
		s.finishAlipayMobileLinkClaim(w, r, attempt, req.ClaimSecret)
		return
	}
	s.finishAlipayMobileSignInClaim(w, r, attempt, req.ClaimSecret)
}

func claimSecretMatches(attempt *alipayMobileAttempt, secret string) bool {
	if secret == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(hashAlipayClaimSecret(secret)), []byte(attempt.ClaimSecretHash)) == 1
}

func (s *APIService) finishAlipayMobileSignInClaim(w http.ResponseWriter, r *http.Request, attempt *alipayMobileAttempt, claimSecret string) {
	if !claimSecretMatches(attempt, claimSecret) {
		jsonError(w, http.StatusUnauthorized, "invalid claim secret")
		return
	}

	updated, err := updateAlipayMobileAttempt(attempt.ID, func(a *alipayMobileAttempt) error {
		if !claimSecretMatches(a, claimSecret) {
			return errAlipayMobileInvalidSecret
		}
		if a.Status == alipayMobileStatusClaimed {
			return errAlipayMobileBadState
		}
		if a.Status != alipayMobileStatusConfirmed {
			return errAlipayMobileBadState
		}
		if a.UserID == 0 {
			return statusError{code: http.StatusConflict, message: "attempt is missing resolved user"}
		}
		a.Status = alipayMobileStatusClaimed
		return nil
	})
	if err != nil {
		writeAlipayMobileErr(w, err)
		return
	}

	user, err := s.Store.GetUser(r.Context(), &store.FindUser{ID: &updated.UserID})
	if err != nil || user == nil {
		jsonError(w, http.StatusInternalServerError, "failed to load user")
		return
	}
	if user.RowStatus == store.Archived {
		jsonError(w, http.StatusForbidden, "user has been archived")
		return
	}

	sctx := s.signInContextFromHTTP(r)
	accessToken, expiresAt, err := s.doSignIn(sctx, user)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "failed to sign in")
		return
	}
	applyHeaderCarrierCookies(w, sctx)
	writeJSON(w, http.StatusOK, map[string]any{
		"status":                alipayMobileStatusClaimed,
		"accessToken":           accessToken,
		"accessTokenExpireTime": expiresAt.UTC().Format(time.RFC3339),
		"flowMode":              updated.FlowMode,
		"returnUrl":             updated.ReturnURL,
	})
}

func (s *APIService) finishAlipayMobileLinkClaim(w http.ResponseWriter, r *http.Request, attempt *alipayMobileAttempt, claimSecret string) {
	if !claimSecretMatches(attempt, claimSecret) {
		jsonError(w, http.StatusUnauthorized, "invalid claim secret")
		return
	}
	user := s.currentUserFromHTTP(r)
	if user == nil {
		jsonError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if attempt.LinkingUserID == 0 || user.ID != attempt.LinkingUserID {
		jsonError(w, http.StatusForbidden, "signed-in user no longer matches the linking user")
		return
	}

	updated, err := updateAlipayMobileAttempt(attempt.ID, func(a *alipayMobileAttempt) error {
		if !claimSecretMatches(a, claimSecret) {
			return errAlipayMobileInvalidSecret
		}
		if a.Status == alipayMobileStatusClaimed {
			return errAlipayMobileBadState
		}
		if a.Status != alipayMobileStatusConfirmed {
			return errAlipayMobileBadState
		}
		if a.ExternUID == "" || a.ProviderUID == "" {
			return statusError{code: http.StatusConflict, message: "attempt is missing external identity"}
		}
		a.Status = alipayMobileStatusClaimed
		return nil
	})
	if err != nil {
		writeAlipayMobileErr(w, err)
		return
	}

	if err := s.checkManagedExistence(r.Context(), linkedIdentityName(user, updated.ProviderUID)); err != nil {
		jsonError(w, http.StatusConflict, status.Convert(err).Message())
		return
	}
	if _, err := s.bindSSOIdentityToUser(r.Context(), user, updated.ProviderUID, updated.ExternUID); err != nil {
		st, _ := status.FromError(err)
		jsonError(w, http.StatusConflict, st.Message())
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"status":    alipayMobileStatusClaimed,
		"flowMode":  updated.FlowMode,
		"returnUrl": updated.ReturnURL,
	})
}

func writeAlipayMobileErr(w http.ResponseWriter, err error) {
	if se, ok := err.(statusError); ok {
		jsonError(w, se.code, se.message)
		return
	}
	jsonError(w, http.StatusInternalServerError, err.Error())
}

// resetAlipayMobileAttemptsForTest clears the in-memory store. Test-only.
func resetAlipayMobileAttemptsForTest() {
	alipayMobileAttempts.Lock()
	defer alipayMobileAttempts.Unlock()
	alipayMobileAttempts.m = map[string]*alipayMobileAttempt{}
}
