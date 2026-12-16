module.exports = async function decide(token, state, questions, signal) {
  const res = await fetch(
    "https://opencode.ai/inference/go/systemone/v1/systemone",
    {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "User-Agent": "FreeHand/0.1.5",
      },
      body: JSON.stringify({
        model: "jev-1.14",
        state: JSON.stringify(state), questions,
      }),
    },
  );
  if (!res.ok) throw Error("Decision unavailable");
  const { answers } = await res.json();
  return answers;
};
