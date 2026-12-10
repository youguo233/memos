// Package alipay implements Alipay website login as an identity provider.
package alipay

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/pkg/errors"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/provider/idp"
)

const (
	defaultAuthURL    = "https://openauth.alipay.com/oauth2/publicAppAuthorize.htm"
	defaultGatewayURL = "https://openapi.alipay.com/gateway.do"
	defaultScope      = "auth_user"
	requestTimeout    = 15 * time.Second
)

// IdentityProvider talks to Alipay's website OAuth and OpenAPI gateway.
type IdentityProvider struct {
	config     *storepb.AlipayConfig
	authURL    string
	gatewayURL string
	privateKey *rsa.PrivateKey
	publicKey  *rsa.PublicKey
	httpClient *http.Client
	now        func() time.Time
}

// NewIdentityProvider validates the config and prepares signing keys.
func NewIdentityProvider(config *storepb.AlipayConfig) (*IdentityProvider, error) {
	if config == nil {
		return nil, errors.New("alipay config is required")
	}
	if strings.TrimSpace(config.AppId) == "" {
		return nil, errors.New(`the field "appId" is empty but required`)
	}
	if strings.TrimSpace(config.PrivateKey) == "" {
		return nil, errors.New(`the field "privateKey" is empty but required`)
	}
	privateKey, err := parsePrivateKey(config.PrivateKey)
	if err != nil {
		return nil, errors.Wrap(err, "failed to parse alipay private key")
	}
	var publicKey *rsa.PublicKey
	if strings.TrimSpace(config.AlipayPublicKey) != "" {
		publicKey, err = parsePublicKey(config.AlipayPublicKey)
		if err != nil {
			return nil, errors.Wrap(err, "failed to parse alipay public key")
		}
	}
	return &IdentityProvider{
		config:     config,
		authURL:    defaultAuthURL,
		gatewayURL: defaultGatewayURL,
		privateKey: privateKey,
		publicKey:  publicKey,
		httpClient: &http.Client{Timeout: requestTimeout},
		now: func() time.Time {
			return time.Now().In(time.FixedZone("CST", 8*60*60))
		},
	}, nil
}

// AuthURL builds the Alipay website authorization URL.
func (p *IdentityProvider) AuthURL(redirectURI, state string) (string, error) {
	authURL, err := url.Parse(p.authURL)
	if err != nil {
		return "", errors.Wrap(err, "invalid alipay auth url")
	}
	query := authURL.Query()
	query.Set("app_id", p.config.AppId)
	query.Set("scope", p.Scope())
	query.Set("redirect_uri", redirectURI)
	if state != "" {
		query.Set("state", state)
	}
	authURL.RawQuery = query.Encode()
	return authURL.String(), nil
}

// Scope returns the configured scope or auth_user.
func (p *IdentityProvider) Scope() string {
	if scope := strings.TrimSpace(p.config.Scope); scope != "" {
		return scope
	}
	return defaultScope
}

// flexString accepts a JSON string or number. Alipay documents expires_in as a
// string, but the gateway returns it as a number.
type flexString string

func (s *flexString) UnmarshalJSON(data []byte) error {
	data = bytes.TrimSpace(data)
	if len(data) == 0 || bytes.Equal(data, []byte("null")) {
		*s = ""
		return nil
	}
	if data[0] == '"' {
		var v string
		if err := json.Unmarshal(data, &v); err != nil {
			return err
		}
		*s = flexString(v)
		return nil
	}
	switch data[0] {
	case '-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9':
		if !json.Valid(data) {
			return errors.Errorf("invalid number %s", data)
		}
		*s = flexString(data)
		return nil
	default:
		return errors.Errorf("expected string or number, got %s", data)
	}
}

func (s flexString) String() string {
	return string(s)
}

type oauthTokenResponse struct {
	AccessToken  flexString `json:"access_token"`
	UserID       flexString `json:"user_id"`
	OpenID       flexString `json:"open_id"`
	ExpiresIn    flexString `json:"expires_in"`
	RefreshToken flexString `json:"refresh_token"`
	Code         flexString `json:"code"`
	Msg          flexString `json:"msg"`
	SubCode      flexString `json:"sub_code"`
	SubMsg       flexString `json:"sub_msg"`
}

type userInfoResponse struct {
	UserID   flexString `json:"user_id"`
	OpenID   flexString `json:"open_id"`
	NickName flexString `json:"nick_name"`
	Avatar   flexString `json:"avatar"`
	Code     flexString `json:"code"`
	Msg      flexString `json:"msg"`
	SubCode  flexString `json:"sub_code"`
	SubMsg   flexString `json:"sub_msg"`
}

// ExchangeAndUserInfo exchanges auth_code for a token and loads the user profile.
func (p *IdentityProvider) ExchangeAndUserInfo(ctx context.Context, authCode string) (*idp.IdentityProviderUserInfo, error) {
	if strings.TrimSpace(authCode) == "" {
		return nil, errors.New("authorization code is required")
	}
	token, err := p.exchangeToken(ctx, authCode)
	if err != nil {
		return nil, err
	}
	identifier := firstNonEmpty(token.UserID.String(), token.OpenID.String())
	if identifier == "" {
		return nil, errors.New("alipay token response missing user_id and open_id")
	}

	userInfo := &idp.IdentityProviderUserInfo{
		Identifier:  identifier,
		DisplayName: identifier,
	}
	if token.AccessToken == "" {
		return userInfo, nil
	}

	profile, err := p.fetchUserInfo(ctx, token.AccessToken.String())
	if err != nil {
		// Token already identified the user; profile enrichment is best-effort
		// when auth_user was not granted or the share API fails.
		return userInfo, nil
	}
	if profileID := firstNonEmpty(profile.UserID.String(), profile.OpenID.String()); profileID != "" {
		userInfo.Identifier = profileID
	}
	if nick := strings.TrimSpace(profile.NickName.String()); nick != "" {
		userInfo.DisplayName = nick
	} else if userInfo.DisplayName == "" {
		userInfo.DisplayName = userInfo.Identifier
	}
	userInfo.AvatarURL = strings.TrimSpace(profile.Avatar.String())
	return userInfo, nil
}

func (p *IdentityProvider) exchangeToken(ctx context.Context, authCode string) (*oauthTokenResponse, error) {
	params := p.commonParams("alipay.system.oauth.token")
	params["grant_type"] = "authorization_code"
	params["code"] = authCode
	body, err := p.doGateway(ctx, params, "alipay_system_oauth_token_response")
	if err != nil {
		return nil, err
	}
	var response oauthTokenResponse
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, errors.Wrap(err, "failed to unmarshal alipay oauth token response")
	}
	if err := checkAlipayBizError(response.Code.String(), response.Msg.String(), response.SubCode.String(), response.SubMsg.String()); err != nil {
		return nil, err
	}
	if response.AccessToken == "" && firstNonEmpty(response.UserID.String(), response.OpenID.String()) == "" {
		return nil, errors.New("alipay oauth token response missing access_token and user id")
	}
	return &response, nil
}

func (p *IdentityProvider) fetchUserInfo(ctx context.Context, accessToken string) (*userInfoResponse, error) {
	params := p.commonParams("alipay.user.info.share")
	params["auth_token"] = accessToken
	body, err := p.doGateway(ctx, params, "alipay_user_info_share_response")
	if err != nil {
		return nil, err
	}
	var response userInfoResponse
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, errors.Wrap(err, "failed to unmarshal alipay user info response")
	}
	if err := checkAlipayBizError(response.Code.String(), response.Msg.String(), response.SubCode.String(), response.SubMsg.String()); err != nil {
		return nil, err
	}
	return &response, nil
}

func (p *IdentityProvider) commonParams(method string) map[string]string {
	return map[string]string{
		"app_id":    p.config.AppId,
		"method":    method,
		"format":    "JSON",
		"charset":   "utf-8",
		"sign_type": "RSA2",
		"timestamp": p.now().Format("2006-01-02 15:04:05"),
		"version":   "1.0",
	}
}

func (p *IdentityProvider) doGateway(ctx context.Context, params map[string]string, responseNode string) ([]byte, error) {
	sign, err := SignRSA2(params, p.privateKey)
	if err != nil {
		return nil, err
	}
	params["sign"] = sign

	form := url.Values{}
	for key, value := range params {
		form.Set(key, value)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.gatewayURL, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, errors.Wrap(err, "failed to create alipay gateway request")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded;charset=utf-8")

	resp, err := p.httpClient.Do(req)
	if err != nil {
		return nil, errors.Wrap(err, "failed to call alipay gateway")
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, errors.Wrap(err, "failed to read alipay gateway response")
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, errors.Errorf("alipay gateway returned status %d: %s", resp.StatusCode, string(raw))
	}

	content, signValue, err := extractResponseContent(string(raw), responseNode)
	if err != nil {
		// Fall back to JSON decode of the envelope when content extraction fails.
		var envelope map[string]json.RawMessage
		if unmarshalErr := json.Unmarshal(raw, &envelope); unmarshalErr != nil {
			return nil, errors.Wrap(err, "failed to parse alipay gateway response")
		}
		if errNode, ok := envelope["error_response"]; ok {
			var errBody struct {
				Code    string `json:"code"`
				Msg     string `json:"msg"`
				SubCode string `json:"sub_code"`
				SubMsg  string `json:"sub_msg"`
			}
			_ = json.Unmarshal(errNode, &errBody)
			return nil, checkAlipayBizError(errBody.Code, errBody.Msg, errBody.SubCode, errBody.SubMsg)
		}
		node, ok := envelope[responseNode]
		if !ok {
			return nil, errors.Errorf("alipay gateway response missing %s", responseNode)
		}
		return node, nil
	}

	if p.publicKey != nil && signValue != "" {
		if err := VerifyRSA2(content, signValue, p.publicKey); err != nil {
			return nil, errors.Wrap(err, "failed to verify alipay response signature")
		}
	}
	return []byte(content), nil
}

// SignRSA2 builds the Alipay RSA2 signature for the given parameters.
func SignRSA2(params map[string]string, privateKey *rsa.PrivateKey) (string, error) {
	content := buildSignContent(params)
	sum := sha256.Sum256([]byte(content))
	signature, err := rsa.SignPKCS1v15(rand.Reader, privateKey, crypto.SHA256, sum[:])
	if err != nil {
		return "", errors.Wrap(err, "failed to sign alipay request")
	}
	return base64.StdEncoding.EncodeToString(signature), nil
}

// VerifyRSA2 verifies an Alipay RSA2 response signature over content.
func VerifyRSA2(content, signature string, publicKey *rsa.PublicKey) error {
	raw, err := base64.StdEncoding.DecodeString(signature)
	if err != nil {
		return errors.Wrap(err, "invalid alipay signature encoding")
	}
	sum := sha256.Sum256([]byte(content))
	if err := rsa.VerifyPKCS1v15(publicKey, crypto.SHA256, sum[:], raw); err != nil {
		return errors.Wrap(err, "alipay signature mismatch")
	}
	return nil
}

func buildSignContent(params map[string]string) string {
	keys := make([]string, 0, len(params))
	for key, value := range params {
		if key == "sign" || value == "" {
			continue
		}
		keys = append(keys, key)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, key := range keys {
		parts = append(parts, key+"="+params[key])
	}
	return strings.Join(parts, "&")
}

func extractResponseContent(body, responseNode string) (content, signature string, err error) {
	nodeKey := `"` + responseNode + `"`
	nodeIdx := strings.Index(body, nodeKey)
	if nodeIdx < 0 {
		return "", "", errors.Errorf("response node %s not found", responseNode)
	}
	colonIdx := strings.Index(body[nodeIdx+len(nodeKey):], ":")
	if colonIdx < 0 {
		return "", "", errors.New("response node value missing")
	}
	start := nodeIdx + len(nodeKey) + colonIdx + 1
	for start < len(body) && (body[start] == ' ' || body[start] == '\n' || body[start] == '\r' || body[start] == '\t') {
		start++
	}
	if start >= len(body) || body[start] != '{' {
		return "", "", errors.New("response node is not a JSON object")
	}
	end, err := findJSONObjectEnd(body, start)
	if err != nil {
		return "", "", err
	}
	content = body[start : end+1]

	signKey := `"sign"`
	signIdx := strings.Index(body[end+1:], signKey)
	if signIdx >= 0 {
		rest := body[end+1+signIdx+len(signKey):]
		colon := strings.Index(rest, ":")
		if colon >= 0 {
			rest = rest[colon+1:]
			quote := strings.Index(rest, `"`)
			if quote >= 0 {
				rest = rest[quote+1:]
				endQuote := strings.Index(rest, `"`)
				if endQuote >= 0 {
					signature = rest[:endQuote]
				}
			}
		}
	}
	return content, signature, nil
}

func findJSONObjectEnd(body string, start int) (int, error) {
	depth := 0
	inString := false
	escaped := false
	for i := start; i < len(body); i++ {
		ch := body[i]
		if inString {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '"' {
				inString = false
			}
			continue
		}
		switch ch {
		case '"':
			inString = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return i, nil
			}
		}
	}
	return 0, errors.New("unclosed JSON object in alipay response")
}

func checkAlipayBizError(code, msg, subCode, subMsg string) error {
	if code == "" || code == "10000" {
		return nil
	}
	detail := msg
	if subCode != "" || subMsg != "" {
		detail = fmt.Sprintf("%s (%s: %s)", msg, subCode, subMsg)
	}
	return errors.Errorf("alipay api error %s: %s", code, detail)
}

func parsePrivateKey(raw string) (*rsa.PrivateKey, error) {
	keyBytes, err := decodeKeyMaterial(raw, "PRIVATE KEY", "RSA PRIVATE KEY")
	if err != nil {
		return nil, err
	}
	if key, err := x509.ParsePKCS8PrivateKey(keyBytes); err == nil {
		rsaKey, ok := key.(*rsa.PrivateKey)
		if !ok {
			return nil, errors.New("private key is not RSA")
		}
		return rsaKey, nil
	}
	rsaKey, err := x509.ParsePKCS1PrivateKey(keyBytes)
	if err != nil {
		return nil, errors.Wrap(err, "unsupported private key format")
	}
	return rsaKey, nil
}

func parsePublicKey(raw string) (*rsa.PublicKey, error) {
	keyBytes, err := decodeKeyMaterial(raw, "PUBLIC KEY", "RSA PUBLIC KEY")
	if err != nil {
		return nil, err
	}
	if key, err := x509.ParsePKIXPublicKey(keyBytes); err == nil {
		rsaKey, ok := key.(*rsa.PublicKey)
		if !ok {
			return nil, errors.New("public key is not RSA")
		}
		return rsaKey, nil
	}
	rsaKey, err := x509.ParsePKCS1PublicKey(keyBytes)
	if err != nil {
		return nil, errors.Wrap(err, "unsupported public key format")
	}
	return rsaKey, nil
}

func decodeKeyMaterial(raw string, pemTypes ...string) ([]byte, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("empty key")
	}
	if block, _ := pem.Decode([]byte(trimmed)); block != nil {
		for _, pemType := range pemTypes {
			if block.Type == pemType {
				return block.Bytes, nil
			}
		}
		// Accept any PRIVATE/PUBLIC KEY block type Alipay may emit.
		if strings.Contains(block.Type, "PRIVATE KEY") || strings.Contains(block.Type, "PUBLIC KEY") {
			return block.Bytes, nil
		}
		return nil, errors.Errorf("unexpected PEM type %q", block.Type)
	}

	// Alipay often hands out bare base64 without PEM headers.
	compact := strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '\r' || r == ' ' || r == '\t':
			return -1
		default:
			return r
		}
	}, trimmed)
	decoded, err := base64.StdEncoding.DecodeString(compact)
	if err != nil {
		return nil, errors.Wrap(err, "key is neither PEM nor base64")
	}
	return decoded, nil
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}
