# Licensing

Copyright (c) 2026 efec AG

yacRag consists of two parts with different licenses:

| Part                                            | License                                                        |
| ----------------------------------------------- | -------------------------------------------------------------- |
| Everything outside `ee/` (the "Core")           | [GNU AGPL v3.0 only](LICENSE), with the additional terms below |
| Everything in `ee/` (the "Enterprise Features") | [yacRag Enterprise License](ee/LICENSE)                        |

The Enterprise Features are the SharePoint/OneDrive connector and the direct sign-in with Microsoft Entra ID, including its group sync. The Core runs without them. Sign-in with Keycloak is part of the Core.

The Enterprise Features need a commercial license only in organizations with more than 10 users. Hosting and selling are free under the same rule, counted per customer. Public universities use everything free of charge.

Third-party components keep their own licenses. Versions before 0.3.0 were published under the yacRag License 1.2 and stay under it.

## Commercial license for all of yacRag (optional)

On request, efec AG also offers a commercial license that covers all features of yacRag, the Core as well as the Enterprise Features in `ee/`. It is an option, for example if you want to use the Core without the obligations of the AGPL; the free use described above does not depend on it. Please contact us: [efec.de/products/yacrag](https://efec.de/products/yacrag). Details: [LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md).

## Additional permission under section 7 of the AGPL

If you modify the Core, or any covered work, by linking or combining it with the Enterprise Features (or a modified version of them), the licensors of the Core grant you additional permission to run, propagate and convey the resulting work, and to let users interact with it remotely through a computer network. The Corresponding Source of the resulting work does not have to include the source code of the Enterprise Features. The Enterprise Features themselves remain under the yacRag Enterprise License.

## Additional terms under section 7 of the AGPL

1. **Attribution (section 7(b)).** Copies and modified versions must preserve the copyright notices and, in the Appropriate Legal Notices displayed by the user interface, the author attribution "Based on yacRag, © efec AG".
2. **Origin (section 7(c)).** The origin of the Core must not be misrepresented. Modified versions must be marked in a reasonable way as different from the original version.
3. **Trademarks (section 7(e)).** No rights are granted under trademark law to use the names "yacRag", "yacStack" and "efec" or their logos, except to state the origin of the software truthfully.
