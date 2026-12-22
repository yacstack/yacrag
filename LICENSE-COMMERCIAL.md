# Commercial license

The core of yacRag is open source under the [GNU AGPL v3.0](LICENSE), including sign-in with Keycloak. Only two features, in [`ee/`](ee/) under the [yacRag Enterprise License](ee/LICENSE), need a commercial license from efec AG, and only in organizations with more than 10 users:

- the SharePoint/OneDrive connector
- the direct sign-in with Microsoft Entra ID

## Who needs a license

|                                                                     | Core, including Keycloak (AGPL) | SharePoint, direct Entra ID sign-in (`ee/`)                              |
| ------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------ |
| Own use, up to 10 users                                             | Free                            | Free                                                                     |
| Own use, more than 10 users                                         | Free                            | **Commercial license**                                                   |
| Public universities, including projects and university data centres | Free                            | Free, any number of users                                                |
| Development, testing, evaluation                                    | Free                            | Free                                                                     |
| Hosting yacRag for others, selling it, building it into a product   | Free, under the AGPL            | Free per customer with up to 10 users, above that **commercial license** |

## Optional: commercial license for all features

On request, we also offer a commercial license for all features of yacRag, not only those in `ee/`. It is optional and suits you, for example, if you do not want to meet the obligations of the AGPL because you build yacRag into a closed-source product. Please [contact us](#contact).

## FAQ

**Who counts as a user?**
Every person who accessed an instance that uses SharePoint or the direct Entra ID sign-in within the last 90 days, through the web app, the API, MCP or another system in front of it. Each person counts once, across all instances of an organization. If you host for customers, each customer is counted separately. The number counts all users of the instance, not only those who open SharePoint documents.

**We have more than 10 users but use neither SharePoint nor Entra ID. Do we need a license?**
No. The core, including Keycloak sign-in and all other sources, is free for any number of users.

**We sign in through Keycloak, and Keycloak uses our Entra ID. Do we need a license?**
No. Keycloak sign-in is part of the core, whatever Keycloak itself is connected to. Only the direct connection of yacRag to Entra ID is an Enterprise Feature.

**We grow from 10 to 11 users. What happens?**
You have 30 days to get a license, reduce the number of users or stop using SharePoint and the direct Entra ID sign-in (section 5 of the [yacRag Enterprise License](ee/LICENSE)).

**We are a public university. Do we need a license?**
No. Everything is free for any number of users, including your projects and operation in university data centres for one or more public universities (section 6 of the [yacRag Enterprise License](ee/LICENSE)). Private universities and spin-offs follow the general rules.

**A commercial provider hosts yacRag for our university. Who needs a license?**
Nobody. Use by public universities is free for any number of users, whoever operates it.

**We want to host yacRag for our customers or sell it. Do we need a license?**
Not for hosting or selling itself, and you may charge for it. Only customers with more than 10 users who use SharePoint or the direct Entra ID sign-in need a commercial license; either you or the customer can hold it. Customers are counted separately: ten customers with 8 users each need no license.

**What does the AGPL require when we host yacRag?**
If you modify the core, you must offer the users of your service the source code of your modified version (section 13 of the AGPL).

**We are a consultancy and set up yacRag on our customer's servers.**
You need no license and may charge for your work. With SharePoint or the direct Entra ID sign-in and more than 10 users, the customer needs one.

**May we run yacRag under our own name?**
Yes. Copyright notices and the attribution "Based on yacRag, © efec AG" must stay in place (see [LICENSING.md](LICENSING.md)). The names and logos of yacRag, yacStack and efec are not licensed for your own branding.

**Which version does this apply to?**
Version 0.3.0 and later. Earlier versions stay under the yacRag License 1.2 they were published with.

## What it covers

Terms, price and scope (number of users and instances, hosted customers, exemption from the AGPL, support) are agreed per contract. A commercial license replaces the terms above for the licensee to the extent agreed.

## Contributions

By opening a pull request, its author accepts the [Contributor License Agreement](CLA.md), which allows efec AG to offer contributions under both licenses. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Contact

efec AG – https://efec.de/products/yacrag
