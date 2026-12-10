/* global workbox, corsheaders */

workbox.routing.registerRoute(
	({ url }) => url.pathname === "/blob",
	async (event) => {
		console.log("Got blob req");
		const blobURL = new URL(event.request.url).searchParams.get("url");
		if (!blobURL || !blobURL.startsWith("blob:")) {
			return new Response("missing blob url", { status: 400 });
		}
		try {
			const fetchResponse = await fetch(blobURL);
			return new Response(await fetchResponse.clone().arrayBuffer(), {
				headers: {
					...Object.fromEntries(fetchResponse.headers.entries()),
					...corsheaders,
				},
			});
		} catch (e) {
			return new Response(String(e), { status: 500 });
		}
	},
	"GET",
);

workbox.routing.registerRoute(
	({ url }) => url.pathname === "/display",
	async (event) => {
		const url = new URL(event.request.url);
		const content = url.searchParams.get("content");

		if (content === null) {
			return new Response("missing content", { status: 400 });
		}
		return new Response(content, {
			headers: {
				"content-type": url.searchParams.get("type") || "text/html",
				...corsheaders,
			},
		});
	},
	"GET",
);
