/**
 * SoulWhisper — aiNavigator.js (FIXED)
 *
 * BUG FIXED: Line 20 crashed with "Cannot read properties of undefined (reading 'join')"
 * because nodes passed in can come from TWO different sources:
 *   - navGraphBuilder.graph  → nodes have { label, url, path: string[], keywords }
 *   - siteGraph.searchIndex  → nodes have { label, url, breadcrumb: string[], depth }
 *
 * The old code blindly called n.path.join() which crashes when n.path is undefined.
 * Fix: use (n.path || n.breadcrumb || []) so both formats work safely.
 */

(function() {
  if (!window.soulWhisper) window.soulWhisper = {};

  const GROQ_API_KEY = ""; // Enter your Groq API key here
  const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

  async function reasonNavigation(query, graphNodes) {
    if (!GROQ_API_KEY || !graphNodes?.length) return null;

    console.log(`[AINavigator] Reasoning for: "${query}" with ${graphNodes.length} nodes`);

    // Safely normalise nodes regardless of which source they came from
    const simplifiedGraph = graphNodes
      .filter(n => n && n.url && n.label)
      .map(n => ({
        label: n.label || n.title || '',
        // FIX: handle both path[] (navGraphBuilder) and breadcrumb[] (searchIndex)
        path: (n.path || n.breadcrumb || []).join(' > '),
        url: n.url
      }))
      .slice(0, 100);

    if (!simplifiedGraph.length) return null;

    const systemPrompt = `You are a professional website navigation assistant.
Given a user's voice command and a list of available navigation links (with their menu paths),
determine the single most relevant URL to navigate to.

Rules:
1. Return EXACTLY a JSON object: { "selected_url": "URL", "reasoning": "brief explanation" }
2. If no link matches, return { "selected_url": null }
3. Prioritize matches in labels and menu paths

Available Links:
${JSON.stringify(simplifiedGraph)}`;

    try {
      const response = await fetch(GROQ_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: `Command: "${query}"` }
          ],
          model: "llama-3.3-70b-versatile",
          temperature: 0.1,
          max_tokens: 150,
          response_format: { type: "json_object" }
        })
      });

      if (!response.ok) {
        console.warn("[AINavigator] Groq request failed:", response.status);
        return null;
      }

      const data = await response.json();
      const raw = data?.choices?.[0]?.message?.content;
      if (!raw) return null;

      const result = JSON.parse(raw);
      console.log("[AINavigator] Selected:", result?.selected_url, "| reason:", result?.reasoning);
      return result?.selected_url || null;

    } catch (err) {
      console.error("[AINavigator] Error:", err.message);
      return null;
    }
  }

  async function reasonNextStep(goal, pageData) {
    if (!GROQ_API_KEY) return null;

    console.log(`[AINavigator] Reasoning next step for: "${goal}" on "${pageData.title}"`);

    const prompt = `You are a web navigation agent.

Goal: ${goal}

Current page:
Title: ${pageData.title}

Navbar: ${pageData.zones.navbar.map(l => l.text).join(", ")}
Sidebar: ${pageData.zones.sidebar.map(l => l.text).join(", ")}
Content: ${pageData.zones.content.map(l => l.text).slice(0, 40).join(", ")}
Footer: ${pageData.zones.footer.map(l => l.text).join(", ")}

Question:
Which exact link text should I click NEXT to reach the goal?

Return EXACTLY a JSON object: { "selected_link_text": "EXACT TEXT OF LINK" }
If no link matches at all, or the goal is already met, return { "selected_link_text": null }
Do NOT return anything else. ONLY valid JSON.
`;

    try {
      const response = await fetch(GROQ_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: prompt }],
          model: "llama-3.3-70b-versatile",
          temperature: 0.1,
          max_tokens: 150,
          response_format: { type: "json_object" }
        })
      });

      if (!response.ok) {
        console.warn("[AINavigator] Groq reasonNextStep request failed:", response.status);
        return null;
      }

      const data = await response.json();
      const raw = data?.choices?.[0]?.message?.content;
      if (!raw) return null;

      const result = JSON.parse(raw);
      console.log("[AINavigator] Agent Decision NEXT:", result?.selected_link_text);
      return result?.selected_link_text || null;

    } catch (err) {
      console.error("[AINavigator] Error:", err.message);
      return null;
    }
  }

  window.soulWhisper.aiNavigator = { reasonNavigation, reasonNextStep };
})();
