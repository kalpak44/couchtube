package main

// YouTube's API responses are deeply nested renderer trees whose names change
// between client versions, so these helpers search by shape rather than by path.

func textOf(v any) string {
	m, ok := v.(map[string]any)
	if !ok {
		return ""
	}
	if s, ok := m["simpleText"].(string); ok {
		return s
	}
	if s, ok := m["content"].(string); ok {
		return s
	}
	if runs, ok := m["runs"].([]any); ok {
		out := ""
		for _, r := range runs {
			if rm, ok := r.(map[string]any); ok {
				if t, ok := rm["text"].(string); ok {
					out += t
				}
			}
		}
		return out
	}
	return ""
}

// find returns the first value under key anywhere in the tree, depth first.
func find(v any, key string) any {
	switch t := v.(type) {
	case map[string]any:
		if x, ok := t[key]; ok {
			return x
		}
		for _, child := range t {
			if x := find(child, key); x != nil {
				return x
			}
		}
	case []any:
		for _, child := range t {
			if x := find(child, key); x != nil {
				return x
			}
		}
	}
	return nil
}

// lastThumb picks the largest thumbnail of a thumbnails list or holder.
func lastThumb(v any) string {
	if m, ok := v.(map[string]any); ok {
		v = m["thumbnails"]
	}
	list, ok := v.([]any)
	if !ok || len(list) == 0 {
		return ""
	}
	if m, ok := list[len(list)-1].(map[string]any); ok {
		u, _ := m["url"].(string)
		if len(u) > 2 && u[:2] == "//" {
			u = "https:" + u
		}
		return u
	}
	return ""
}

func accountProfile(resp map[string]any) (name, handle, avatar string) {
	item, _ := find(resp, "accountItem").(map[string]any)
	if item == nil {
		item, _ = find(resp, "accountItemRenderer").(map[string]any)
	}
	if item == nil {
		return "", "", ""
	}
	return textOf(item["accountName"]), textOf(item["channelHandle"]), lastThumb(item["accountPhoto"])
}
