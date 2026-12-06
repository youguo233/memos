// Package vocablookup fills vocabulary cards from a dictionary or an OpenAI-compatible model.
package vocablookup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const DefaultPrompt = `You help a Chinese learner quickly understand and remember an English word or phrase for everyday study: reading, listening, and conversation. Do not assume the word comes from an academic paper.

Reply with JSON only, no markdown fences, using these keys:
- phonetic: American IPA, like /ɪˈnɔːɡjəreɪt/
- definition: senses ranked by how useful they are in ordinary use, at most 4. Format exactly:
【常用】[pos] short English gloss
Chinese gloss
【也作】[pos] short English gloss
Chinese gloss
Use 【常用】 for the 1-2 senses they should learn first. Use 【也作】 for other useful senses. Each English gloss is one short clause. Do not add extra labels such as 高频, 低频, 非常常见, or 学术论文.
- example: two sentences for the most common sense(s). Use natural English that clearly shows the meaning; only use a specialized or academic sentence if that is how the word is typically used. Format exactly:
EN: English sentence.
中: Natural Chinese translation.
EN: English sentence.
中: Natural Chinese translation.
- notes: Chinese only, easy to scan, to help them master the word quickly. Use these headers and "· " bullets; omit an empty section:
【用法】
· how the word is typically used (situation, tone, or grammar), without commenting on how common it is
【搭配】
· key collocations, keep the English phrase and add a brief Chinese note
【变形】
· only genuinely common, important word-family forms a learner should know, such as a very common adjective from a verb, or a frequent noun, verb, or adverb counterpart. For each, give the form, its part of speech, and a brief Chinese gloss. Skip rare, obscure, or unimportant forms. Omit this section if there is no such form
【易混】
· contrast with one close synonym if useful
【记忆】
· one short memory hook

Be accurate and concise. Do not invent unrelated meanings. Do not mention academic papers unless the word itself is mainly scholarly.`

// legacyDefaultPrompts are earlier official defaults. If a user saved one of these
// unchanged, use the current DefaultPrompt so they pick up prompt improvements.
var legacyDefaultPrompts = []string{
	`You help a Chinese graduate student build vocabulary cards while reading English academic papers.
The user message is an English word or phrase (it may be a technical term).
Reply with JSON only, no markdown, using these keys:
- phonetic: IPA transcription, American English preferred, like /.../
- definition: a concise English definition, then a Chinese translation, separated by a newline
- example: one or two natural example sentences (academic register when it fits), one sentence per line
- notes: short Chinese notes on collocations, usage, register, and confusions that matter when reading papers
Keep the content practical and accurate. Do not invent an unrelated meaning.`,
	`You help a Chinese graduate student quickly understand and remember an English word or phrase from academic papers.

Reply with JSON only, no markdown fences, using these keys:
- phonetic: American IPA, like /ɪˈnɔːɡjəreɪt/
- definition: senses ranked by how often the learner will meet them when reading papers, at most 4. Format exactly:
【常用】[pos] short English gloss
Chinese gloss
【也作】[pos] short English gloss
Chinese gloss
Use 【常用】 for the 1-2 senses they should learn first. Use 【也作】 for other useful senses. Each English gloss is one short clause.
- example: two sentences for the most common sense(s), academic when it fits. Format exactly:
EN: English sentence.
中: Natural Chinese translation.
EN: English sentence.
中: Natural Chinese translation.
- notes: Chinese only, easy to scan, to help them master the word quickly. Use these headers and "· " bullets; omit an empty section:
【用法】
· when and why writers choose this word
【搭配】
· key collocations, keep the English phrase and add a brief Chinese note
【易混】
· contrast with one close synonym if useful
【记忆】
· one short memory hook

Be accurate and concise. Do not invent unrelated meanings.`,
	`You help a Chinese learner quickly understand and remember an English word or phrase for everyday study: reading, listening, and conversation. Do not assume the word comes from an academic paper.

Reply with JSON only, no markdown fences, using these keys:
- phonetic: American IPA, like /ɪˈnɔːɡjəreɪt/
- definition: senses ranked by how useful they are in ordinary use, at most 4. Format exactly:
【常用】[pos] short English gloss
Chinese gloss
【也作】[pos] short English gloss
Chinese gloss
Use 【常用】 for the 1-2 senses they should learn first. Use 【也作】 for other useful senses. Each English gloss is one short clause. Do not add extra labels such as 高频, 低频, 非常常见, or 学术论文.
- example: two sentences for the most common sense(s). Use natural English that clearly shows the meaning; only use a specialized or academic sentence if that is how the word is typically used. Format exactly:
EN: English sentence.
中: Natural Chinese translation.
EN: English sentence.
中: Natural Chinese translation.
- notes: Chinese only, easy to scan, to help them master the word quickly. Use these headers and "· " bullets; omit an empty section:
【用法】
· how the word is typically used (situation, tone, or grammar), without commenting on how common it is
【搭配】
· key collocations, keep the English phrase and add a brief Chinese note
【易混】
· contrast with one close synonym if useful
【记忆】
· one short memory hook

Be accurate and concise. Do not invent unrelated meanings. Do not mention academic papers unless the word itself is mainly scholarly.`,
}

func normalizePrompt(s string) string {
	return strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
}

func isLegacyDefaultPrompt(prompt string) bool {
	normalized := normalizePrompt(prompt)
	for _, legacy := range legacyDefaultPrompts {
		if normalized == normalizePrompt(legacy) {
			return true
		}
	}
	return false
}

func resolvePrompt(saved string) string {
	prompt := strings.TrimSpace(saved)
	if prompt == "" || isLegacyDefaultPrompt(prompt) {
		return DefaultPrompt
	}
	return prompt
}

// optionalLLMParams may be omitted and retried if a model rejects them.
var optionalLLMParams = []string{
	"temperature",
	"top_p",
	"top_k",
	"presence_penalty",
	"frequency_penalty",
	"max_tokens",
	"max_completion_tokens",
	"enable_thinking",
	"chat_template_kwargs",
	"response_format",
}

// LLMTimeout is how long a model lookup may take, including slower compatible APIs.
const LLMTimeout = 90 * time.Second

var httpClient = &http.Client{Timeout: LLMTimeout}

// Result is the filled-in card content from a lookup.
type Result struct {
	Phonetic   string `json:"phonetic"`
	Definition string `json:"definition"`
	Example    string `json:"example"`
	Notes      string `json:"notes"`
	AudioURL   string `json:"audioUrl,omitempty"`
	Source     string `json:"source"`
}

// LLMConfig is an OpenAI-compatible chat completions endpoint.
type LLMConfig struct {
	BaseURL string
	APIKey  string
	Model   string
	Prompt  string
}

func NormalizeChatCompletionsURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return "", fmt.Errorf("invalid API base URL")
	}
	path := strings.TrimRight(u.Path, "/")
	switch {
	case strings.HasSuffix(path, "/chat/completions"):
		// already a full endpoint
	case path == "":
		path = "/v1/chat/completions"
	default:
		path += "/chat/completions"
	}
	u.Path = path
	u.Fragment = ""
	return u.String(), nil
}

type flexContent struct{ Text string }

func (c *flexContent) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if len(b) == 0 || string(b) == "null" {
		c.Text = ""
		return nil
	}
	switch b[0] {
	case '"':
		return json.Unmarshal(b, &c.Text)
	case '{':
		c.Text = string(b)
		return nil
	case '[':
		var parts []struct {
			Type     string `json:"type"`
			Text     string `json:"text"`
			Thinking string `json:"thinking"`
			Content  string `json:"content"`
		}
		if err := json.Unmarshal(b, &parts); err != nil {
			return err
		}
		var texts []string
		var thinking []string
		for _, part := range parts {
			kind := strings.ToLower(part.Type)
			if kind == "thinking" || kind == "reasoning" || kind == "think" {
				if part.Thinking != "" {
					thinking = append(thinking, part.Thinking)
				} else if part.Text != "" {
					thinking = append(thinking, part.Text)
				}
				continue
			}
			if part.Text != "" {
				texts = append(texts, part.Text)
			} else if part.Content != "" {
				texts = append(texts, part.Content)
			}
		}
		c.Text = strings.Join(texts, "")
		if strings.TrimSpace(c.Text) == "" {
			c.Text = strings.Join(thinking, "")
		}
		return nil
	default:
		return fmt.Errorf("unsupported content type")
	}
}

func redact(s, secret string) string {
	if secret != "" && strings.Contains(s, secret) {
		return strings.ReplaceAll(s, secret, "****")
	}
	return s
}

func shouldDisableThinking(endpoint string) bool {
	host := strings.ToLower(endpoint)
	return strings.Contains(host, "aliyuncs.com") || strings.Contains(host, "dashscope")
}

func timeoutOrRequestError(err error, secret string) error {
	msg := redact(err.Error(), secret)
	lower := strings.ToLower(msg)
	if errors.Is(err, context.DeadlineExceeded) || strings.Contains(lower, "deadline exceeded") || strings.Contains(lower, "timeout") {
		return fmt.Errorf("the model request timed out after %s; try again, or switch to a faster model", LLMTimeout)
	}
	return fmt.Errorf("the model request failed: %s", msg)
}

type llmAPIResponse struct {
	Error struct {
		Message string `json:"message"`
		Param   string `json:"param"`
		Code    string `json:"code"`
		Type    string `json:"type"`
	} `json:"error"`
	Choices []struct {
		FinishReason string `json:"finish_reason"`
		Message      struct {
			Content          flexContent `json:"content"`
			ReasoningContent string      `json:"reasoning_content"`
		} `json:"message"`
	} `json:"choices"`
}

func mentionsParam(lower, name string) bool {
	for _, wrap := range []string{"'" + name + "'", `"` + name + `"`, "`" + name + "`"} {
		if strings.Contains(lower, wrap) {
			return true
		}
	}
	start := 0
	for {
		i := strings.Index(lower[start:], name)
		if i < 0 {
			return false
		}
		i += start
		leftOK := i == 0 || !isIdentByte(lower[i-1])
		right := i + len(name)
		rightOK := right == len(lower) || !isIdentByte(lower[right])
		if leftOK && rightOK {
			return true
		}
		start = i + len(name)
	}
}

func isIdentByte(b byte) bool {
	return b == '_' || (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9')
}

func isUnsupportedParamError(lower string) bool {
	if strings.Contains(lower, "unsupported parameter") ||
		strings.Contains(lower, "unsupported value") ||
		strings.Contains(lower, "unknown parameter") ||
		strings.Contains(lower, "invalid parameter") ||
		strings.Contains(lower, "unexpected parameter") ||
		strings.Contains(lower, "not a valid parameter") {
		return true
	}
	if !strings.Contains(lower, "not supported") &&
		!strings.Contains(lower, "is not allowed") &&
		!strings.Contains(lower, "does not support") {
		return false
	}
	if strings.Contains(lower, "parameter") || strings.Contains(lower, "param") {
		return true
	}
	for _, name := range optionalLLMParams {
		if mentionsParam(lower, name) {
			return true
		}
	}
	return false
}

func unsupportedRequestParams(message, paramField string, payload map[string]any) []string {
	var names []string
	seen := map[string]bool{}
	add := func(name string) {
		name = strings.TrimSpace(strings.ToLower(name))
		if name == "" || seen[name] || name == "model" || name == "messages" {
			return
		}
		if _, ok := payload[name]; !ok {
			return
		}
		seen[name] = true
		names = append(names, name)
	}
	lower := strings.ToLower(message)
	if paramField != "" && isUnsupportedParamError(lower) {
		add(paramField)
	}
	if !isUnsupportedParamError(lower) {
		return names
	}
	for _, name := range optionalLLMParams {
		if mentionsParam(lower, name) {
			add(name)
		}
	}
	return names
}

func postChatCompletions(ctx context.Context, endpoint, apiKey string, payloadBody map[string]any) (*llmAPIResponse, int, error) {
	payload, err := json.Marshal(payloadBody)
	if err != nil {
		return nil, 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+apiKey)

	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, resp.StatusCode, fmt.Errorf("failed to read the model response")
	}
	var parsed llmAPIResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, resp.StatusCode, fmt.Errorf("the model lookup failed (%d)", resp.StatusCode)
		}
		return nil, resp.StatusCode, fmt.Errorf("the model response was not valid JSON")
	}
	return &parsed, resp.StatusCode, nil
}

func lookupErrorMessage(parsed *llmAPIResponse, status int, secret string) error {
	if parsed != nil && parsed.Error.Message != "" {
		return fmt.Errorf("the model lookup failed: %s", redact(parsed.Error.Message, secret))
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("the model lookup failed (%d)", status)
	}
	return nil
}

func LookupLLM(ctx context.Context, cfg LLMConfig, term string) (*Result, error) {
	endpoint, err := NormalizeChatCompletionsURL(cfg.BaseURL)
	if err != nil {
		return nil, err
	}
	prompt := resolvePrompt(cfg.Prompt)
	aliyun := shouldDisableThinking(endpoint)
	if aliyun {
		prompt = ensureJSONInstruction(prompt)
	}
	payloadBody := map[string]any{
		"model":       cfg.Model,
		"temperature": 0.3,
		"max_tokens":  4096,
		"messages": []map[string]string{
			{"role": "system", "content": prompt},
			{"role": "user", "content": term},
		},
	}
	if aliyun {
		payloadBody["enable_thinking"] = false
		payloadBody["chat_template_kwargs"] = map[string]any{"enable_thinking": false}
		payloadBody["response_format"] = map[string]any{"type": "json_object"}
	}

	var parsed *llmAPIResponse
	var status int
	for {
		var reqErr error
		parsed, status, reqErr = postChatCompletions(ctx, endpoint, cfg.APIKey, payloadBody)
		if reqErr != nil {
			if status == 0 {
				return nil, timeoutOrRequestError(reqErr, cfg.APIKey)
			}
			return nil, reqErr
		}
		if lookupErr := lookupErrorMessage(parsed, status, cfg.APIKey); lookupErr != nil {
			dropped := false
			message := ""
			paramField := ""
			if parsed != nil {
				message = parsed.Error.Message
				paramField = parsed.Error.Param
			}
			for _, name := range unsupportedRequestParams(message, paramField, payloadBody) {
				delete(payloadBody, name)
				dropped = true
			}
			if dropped {
				continue
			}
			return nil, lookupErr
		}
		break
	}
	if len(parsed.Choices) == 0 {
		return nil, fmt.Errorf("the model returned an empty response")
	}
	text := strings.TrimSpace(parsed.Choices[0].Message.Content.Text)
	if text == "" {
		text = strings.TrimSpace(parsed.Choices[0].Message.ReasoningContent)
	}
	if text == "" {
		return nil, fmt.Errorf("the model returned an empty response")
	}
	out, err := ParseLLMVocabJSON(text)
	if err != nil && strings.EqualFold(parsed.Choices[0].FinishReason, "length") {
		return nil, fmt.Errorf("the model response was cut off before it finished; try again")
	}
	return out, err
}

func ParseDictionaryJSON(data []byte) (*Result, error) {
	var entries []struct {
		Phonetic  string `json:"phonetic"`
		Phonetics []struct {
			Text  string `json:"text"`
			Audio string `json:"audio"`
		} `json:"phonetics"`
		Meanings []struct {
			PartOfSpeech string `json:"partOfSpeech"`
			Definitions  []struct {
				Definition string `json:"definition"`
				Example    string `json:"example"`
			} `json:"definitions"`
		} `json:"meanings"`
	}
	if err := json.Unmarshal(data, &entries); err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return nil, nil
	}

	phonetic := ""
	audioUS, audioOther := "", ""
	var definitions []string
	var examples []string

	for _, entry := range entries {
		if phonetic == "" {
			phonetic = strings.TrimSpace(entry.Phonetic)
		}
		for _, item := range entry.Phonetics {
			if phonetic == "" {
				phonetic = strings.TrimSpace(item.Text)
			}
			audio := strings.TrimSpace(item.Audio)
			if audio == "" {
				continue
			}
			if strings.Contains(strings.ToLower(audio), "-us") || strings.Contains(strings.ToLower(audio), "us.mp3") {
				if audioUS == "" {
					audioUS = audio
				}
			} else if audioOther == "" {
				audioOther = audio
			}
		}
		for _, meaning := range entry.Meanings {
			pos := strings.TrimSpace(meaning.PartOfSpeech)
			for _, def := range meaning.Definitions {
				text := strings.TrimSpace(def.Definition)
				if text == "" {
					continue
				}
				if pos != "" {
					text = "[" + pos + "] " + text
				}
				if len(definitions) < 6 {
					definitions = append(definitions, text)
				}
				if ex := strings.TrimSpace(def.Example); ex != "" && len(examples) < 3 {
					examples = append(examples, ex)
				}
			}
		}
	}

	out := &Result{
		Phonetic:   phonetic,
		Definition: strings.Join(definitions, "\n"),
		Example:    strings.Join(examples, "\n"),
		AudioURL:   audioUS,
		Source:     "dictionary",
	}
	if out.AudioURL == "" {
		out.AudioURL = audioOther
	}
	if out.Phonetic == "" && out.Definition == "" {
		return nil, nil
	}
	return out, nil
}

func LookupDictionary(ctx context.Context, term string) (*Result, error) {
	u := "https://api.dictionaryapi.dev/api/v2/entries/en/" + url.PathEscape(term)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	client := &http.Client{Timeout: 12 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("the dictionary request failed")
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("failed to read the dictionary response")
	}
	if resp.StatusCode == http.StatusNotFound {
		return nil, nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("the dictionary lookup failed (%d)", resp.StatusCode)
	}
	return ParseDictionaryJSON(body)
}

func MergeAudio(primary, fallback *Result) *Result {
	if primary == nil {
		return fallback
	}
	if fallback == nil {
		return primary
	}
	if primary.Phonetic == "" {
		primary.Phonetic = fallback.Phonetic
	}
	if primary.AudioURL == "" {
		primary.AudioURL = fallback.AudioURL
	}
	return primary
}
